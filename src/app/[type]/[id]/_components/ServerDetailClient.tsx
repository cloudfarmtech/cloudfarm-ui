"use client";

/**
 * ServerDetailClient.tsx — Instance (server) detail screen.
 *
 * `ServerDetailScreen` renders purely from the `ServerDetailView` view-model
 * (8 status buckets, both action modes, the page states and the lock badge);
 * `ServerDetailClient` is the wrapper that composes the live reads and action
 * hooks into that view-model. Data fetching lives in the hooks, not in the
 * screen.
 *
 * Lifecycle actions go through `onAction(name)` to the Nova action loop;
 * parameterized actions open a dialog and submit through `_lib/dialog-submit.ts`.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { isAdminRoles } from "@/lib/auth";
import {
  useActorNames,
  useServerActionLog,
  useServerDetail,
  useServerNetworks,
  useServerSecurity,
  useServerSnapshots,
  useServerVolumes,
  resolveOverviewFloatingIp,
} from "@/hooks/use-server-detail";
import { resolveActorName } from "@/lib/openstack/keystone";
import { useServerActions } from "@/hooks/use-server-actions";
import {
  useServerParamActions,
  paramActionMessages,
  type UseServerParamActionsResult,
} from "@/hooks/use-server-param-actions";
import {
  useServerMetadataActions,
  type UseServerMetadataActionsResult,
} from "@/hooks/use-server-metadata-actions";
import { useFlavorRowByName } from "@/hooks/use-flavors";
import { useVolumeActionRouter } from "@/hooks/use-volume-actions";
import {
  dialogConfig as volumeDialogConfig,
  VolumeActionDialog,
  type VolumeDialogConfig,
} from "@/app/[type]/_components/volume-actions";
import type { VolumeFacts } from "@/app/[type]/_components/_lib/volume-action-gating";
import { useKeypairDetail } from "@/hooks/use-keypairs";
import { ViewFlavorDialog } from "@/app/[type]/_components/ViewFlavorDialog";
import { ViewKeyPairDialog } from "@/app/[type]/_components/ViewKeyPairDialog";
import { canLaunchFlavor } from "@/app/[type]/_components/_lib/flavor-format";
import type { FlavorRow } from "@/app/[type]/_components/flavor-config";
import type { KeypairRow } from "@/app/[type]/_components/keypair-config";
import {
  usePickerFlavors,
  usePickerImages,
  usePickerNetworks,
  usePickerSubnets,
  usePickerExternalNetworks,
  usePickerUnboundPorts,
  usePickerServerPorts,
  usePickerAvailableVolumes,
  usePickerAvailableFloatingIps,
  usePickerSecurityGroups,
  type PickerOption,
} from "@/hooks/use-server-pickers";
import type {
  ConfirmConfig,
  DialogValues,
  DialogConfig,
} from "./server-detail-dialog-types";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { toast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { opTitle, VERBS } from "@/lib/notifications";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { SectionState } from "@/components/patterns/SectionState";
import { readyMeta, type SectionState as SectionReadState } from "@/lib/async-state";
import type { EditGateSession } from "@/lib/resource-edit-gate";
import { deriveEditGateSession } from "../../_components/_lib/list-adapter";

import { Glyph, type GlyphName } from "@/components/icons";
import { SecretReveal } from "@/components/patterns/SecretReveal";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError } from "./detail-chrome";
import {
  STATUS_MODEL,
  RESCUE_STATUS,
  emptyView,
  type ActionsMode,
  type PageState,
  resolveBootSource,
  type ServerDetailView,
  type ServerMetaPair,
  type ServerVolumeRow,
  type ServerStatusKey,
} from "./server-detail-view";
import { type FieldError } from "../_lib/dialog-logic";
import { vncConsoleGate } from "../_lib/action-gating";
import { openVncConsoleFlow } from "../_lib/vnc-console-open";
import { hydrateDialog } from "./_lib/hydrate-dialog";
import { submitDialog } from "./_lib/dialog-submit";
import { foldNetworksIntoPortPicker } from "./_lib/fold-networks-into-ports";
import { associatedFixedIpsFromNetworks } from "./_lib/associated-fixed-ips";
import { ServerConfirm, ParamDialog, bootVolumeInfo } from "./server-detail-dialogs";
import { EditTagsDialog } from "./EditTagsDialog";
import { ActionBar, ActionRequiredBar } from "./server-detail-actions";
import {
  OverviewSection,
  ConsoleSection,
  FaultPanel,
  SecuritySection,
  NetworksSection,
  VolumesSection,
  SnapshotsSection,
  MetadataSection,
  ActionLogSection,
  SECURITY_RULE_COLUMNS,
  NETWORKS_SKELETON_COLUMNS,
  VOLUMES_SKELETON_COLUMNS,
  SNAPSHOTS_SKELETON_COLUMNS,
} from "./server-detail-sections";
import type { ColumnLike } from "@/lib/table-layout";
import { formatServiceError } from "@/lib/openstack/errors";
import styles from "../resource-detail.module.css";

export { OverviewSection } from "./server-detail-sections";

/* -------------------------------- status badge ---------------------------- */

// Resolves the 8-bucket status vocabulary into the `<DetailHeader>` status
// props (it renders the shared <StatusIndicator> internally) so the detail
// header and the /servers list cell paint identically (spinner for
// `transitioning`, warning dot for `action-required`, dot+halo otherwise).
function statusHeaderProps(
  status: ServerStatusKey,
  /** Contextual transition verb (e.g. "Stopping") for the progress spinner. */
  progressLabel?: string,
  /** Discriminates the shared `action-required` bucket (resize vs rescue). */
  actionRequiredKind?: "resize" | "rescue",
) {
  // The `action-required` bucket covers VERIFY_RESIZE and RESCUE. STATUS_MODEL
  // carries the resize case; RESCUE takes RESCUE_STATUS, which brings both its
  // own label ("Rescue") and its own note — nothing is being resized here, so
  // the resize note must not follow it over.
  const spec =
    status === "action-required" && actionRequiredKind === "rescue"
      ? RESCUE_STATUS
      : STATUS_MODEL[status];
  const statusLabel =
    spec.kind === "progress" ? progressLabel ?? spec.label : spec.label;
  return {
    statusKind: spec.kind,
    statusLabel,
    statusNote: spec.note,
  };
}

/* --------------------------------- lock badge ----------------------------- */

function LockBadge({ reason }: { reason?: string }) {
  // `||`, not `??` — an empty-string `locked_reason` must fall back too, or the
  // marker's reason (the whole tooltip/accessible-name sentence) renders blank.
  return <AttributeMarker label="Locked" reason={reason || "This instance is locked to prevent automated deletion."} />
}

/* --------------------------------- action bar ----------------------------- */

/**
 * Resolve a stored field value against a set of live options: the value when
 * it is still a valid option, else "" — NEVER the first option. Its only two
 * callers (`attachNet` / `extNet` below) are the two `noDefault` fields in
 * `DialogFieldNode` (Attach-interface → network, Assign/Allocate floating-IP
 * → external network): those fields render with nothing
 * chosen until the operator picks one explicitly, so the dependent subnet
 * picker must not key off a phantom "first network" either — that would
 * prefetch/render subnet state for a network the UI never actually shows as
 * selected. `usePickerSubnets` already no-ops on an empty id.
 */
function effectiveValue(raw: string, opts: PickerOption[]): string {
  if (raw && opts.some((o) => o.value === raw)) return raw;
  return "";
}

/* ---------------------------- section / load states ----------------------- */

/* ------------------------------- detail screen ---------------------------- */

/** Independent loading/error state for one accordion section. */
export interface SectionRead {
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}

interface Section {
  id: string;
  label: string;
  icon: GlyphName;
  meta: string;
  errorLabel: string;
  body: React.ReactNode;
  /** Overview rides the primary read — a synthetic always-ready SectionRead
   *  (a failed primary read early-returns above and never reaches this
   *  render), kept so its error slot renders identically to every other
   *  detail page. Console has
   *  no slot here: it owns its own isLoading/isError inside ConsoleSection. */
  state?: SectionRead;
  /** The section's own SubResourceTable column set (+ resolved action-track
   *  count) — lets the generic SectionState wrapper below size a table-shaped
   *  loading skeleton that mirrors the section's real column geometry. Omit
   *  for a non-table section (Overview, Console). */
  columns?: ColumnLike[];
  actionCount?: number;
}

interface SectionStates {
  security: SectionRead;
  networks: SectionRead;
  volumes: SectionRead;
  snapshots: SectionRead;
  actionlog: SectionRead;
}

// Exported for `server-detail-focus.test.tsx` only: it renders the real
// action-bar → dialog → `restoreTriggerFocus` wiring (the ONLY way to prove
// that wiring without a browser — see that file's header), not a fake
// mirroring it. `ServerDetailClient` above is the sole production caller.
export function ServerDetailScreen({
  view,
  pageState,
  actionsMode,
  busyLabel,
  onAction,
  paramActions,
  metadataActions,
  onVolumeAction,
  onRetryPrimary,
  sectionStates,
  session,
  admin,
  flavorRow,
  flavorTaxonomyAbsent,
  keypairRow,
}: {
  view: ServerDetailView;
  pageState: PageState;
  actionsMode: ActionsMode;
  /** Contextual transition verb for the status spinner (e.g. "Stopping"). */
  busyLabel?: string;
  onAction: (name: string) => void;
  /** Parameterized-action loop (resize / rescue / rebuild / attach / …). */
  paramActions: UseServerParamActionsResult;
  /** Per-row metadata writes behind the Metadata section. */
  metadataActions: UseServerMetadataActionsResult;
  /** Volume actions — the Volumes section's Resize (Cinder `os-extend`)
   *  goes through the same router the Volumes screens use, so it gets the same
   *  tracked toast, transition poll and cache reconciliation. */
  onVolumeAction: ReturnType<typeof useVolumeActionRouter>;
  onRetryPrimary: () => void;
  sectionStates: SectionStates;
  /** Ownership/policy session facts for `resourceEditGate` — threaded to the
   *  Delete action's ownership gate. See
   *  `src/app/[type]/_components/_lib/server-edit-gate.ts`. */
  session: EditGateSession;
  /** Role-gated: the Project field is admin-only. */
  admin: boolean;
  /** The instance's flavor and key pair, resolved to the SAME row shapes the
   *  Flavors / Key Pairs lists build, so Overview can open the same View
   *  dialogs. Null when Nova can't resolve them: a flavor or key pair can be
   *  deleted while its instances keep running. */
  flavorRow: FlavorRow | null;
  flavorTaxonomyAbsent: boolean;
  keypairRow: KeypairRow | null;
}) {
  const router = useRouter();
  const [confirm, setConfirm] = React.useState<ConfirmConfig | null>(null);
  const [dialog, setDialog] = React.useState<DialogConfig | null>(null);
  // Live mirror of the open ParamDialog's field values, lifted so dependent
  // pickers (subnet ← chosen network, external subnet ← chosen external network)
  // can key on the current selection. ParamDialog still owns the canonical state;
  // this is a read-only echo fed via `onValuesChange`.
  const [dialogValues, setDialogValues] = React.useState<DialogValues>({});

  // Focus restore on dialog close (a11y). The action bar re-renders its
  // disabled state while a dialog is open, which can detach the original
  // trigger node — so Radix's FocusScope has nothing to restore to and dumps
  // focus on <body>. We capture the invoking element at open time and restore
  // it on close ourselves (via onCloseAutoFocus), falling back to the action
  // bar's "More" button (a stable anchor) if the trigger was unmounted.
  const triggerRef = React.useRef<HTMLElement | null>(null);
  const actionBarRef = React.useRef<HTMLDivElement | null>(null);

  const captureTrigger = React.useCallback(() => {
    const el = document.activeElement;
    triggerRef.current = el instanceof HTMLElement ? el : null;
  }, []);

  const openConfirm = React.useCallback(
    (cfg: ConfirmConfig) => {
      captureTrigger();
      setConfirm(cfg);
    },
    [captureTrigger],
  );

  const openDialog = React.useCallback(
    (cfg: DialogConfig) => {
      captureTrigger();
      setDialog(cfg);
    },
    [captureTrigger],
  );

  // "Edit tags" opens the ONE canonical EditTagsDialog every top-level
  // resource's tags action shares (routers/networks/ports/images/load
  // balancers) — not a ParamDialog kind.
  const [editTagsOpen, setEditTagsOpen] = React.useState(false);
  const openEditTags = React.useCallback(() => {
    captureTrigger();
    setEditTagsOpen(true);
  }, [captureTrigger]);

  // Overview inline-edit dialog — Description only, a single textarea
  // seeded from the current view value. Metadata has its own per-row section
  // and does not route here.
  const openEditDialog = React.useCallback(
    (key: string) => {
      if (key === "description") {
        openDialog({
          kind: "desc",
          initial: { desc: view.overview.description },
          fields: [
            {
              key: "desc",
              label: "Description",
              type: "textarea",
            },
          ],
        });
      }
    },
    [openDialog, view.overview.description],
  );

  // Metadata Remove (per-row). Add and Edit happen in place through the
  // shared KeyValueSection; only Remove — destructive and irreversible — uses a
  // dialog.
  const [metaDialog, setMetaDialog] = React.useState<{ kind: "remove"; key: string; value: string } | null>(null);
  // Volumes → Resize. Builds the SAME `extend` config the Volumes screens build
  // and hands it to the SAME shared dialog; only the facts are assembled here,
  // from the row this section already renders. `hasSnapshots` is false because
  // this page does not read the volume's snapshots — it is read by `revert`
  // alone, never by `extend`, so the extend config and its grow-only floor are
  // unaffected.
  const [resizeVolume, setResizeVolume] = React.useState<VolumeDialogConfig | null>(null);
  const openResizeVolume = React.useCallback(
    (row: ServerVolumeRow) => {
      if (row.sizeGb == null || !row.volumeId) return;
      const facts: VolumeFacts = {
        name: row.name,
        size: row.sizeGb,
        status: row.status ?? "in-use",
        attached: true,
        bootable: row.role === "boot",
        hasSnapshots: false,
      };
      const cfg = volumeDialogConfig("extend", facts);
      if (!cfg) return;
      captureTrigger();
      setResizeVolumeId(row.volumeId);
      setResizeVolumeFacts(facts);
      setResizeVolume(cfg);
    },
    [captureTrigger],
  );
  const [resizeVolumeId, setResizeVolumeId] = React.useState<string | null>(null);
  const [resizeVolumeFacts, setResizeVolumeFacts] = React.useState<VolumeFacts | null>(null);

  // Flavor / Key Pair View-details — the SAME dialogs the Flavors and Key Pairs
  // lists open. Neither resource has a detail route; the dialog IS its detail
  // surface, so Overview reaches it rather than dead-ending on a name.
  const [viewFlavorOpen, setViewFlavorOpen] = React.useState(false);
  const [viewKeyPairOpen, setViewKeyPairOpen] = React.useState(false);
  const openViewFlavor = React.useCallback(() => {
    captureTrigger();
    setViewFlavorOpen(true);
  }, [captureTrigger]);
  const openViewKeyPair = React.useCallback(() => {
    captureTrigger();
    setViewKeyPairOpen(true);
  }, [captureTrigger]);

  const openRemoveMeta = React.useCallback(
    (row: ServerMetaPair) => {
      captureTrigger();
      setMetaDialog({ kind: "remove", key: row.key, value: row.value });
    },
    [captureTrigger],
  );

  const restoreTriggerFocus = React.useCallback((event: Event) => {
    // Take over from Radix: it would otherwise focus a now-detached node and
    // leave focus on <body>.
    event.preventDefault();
    const stored = triggerRef.current;
    if (stored && stored.isConnected) {
      stored.focus();
      return;
    }
    const bar = actionBarRef.current;
    const fallback =
      bar?.querySelector<HTMLElement>("[data-action-more]") ??
      bar?.querySelector<HTMLElement>(
        'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      );
    fallback?.focus();
  }, []);
  const [openSections, setOpenSections] = React.useState<string[]>(["overview"]);
  const [consoleState, setConsoleState] = React.useState<{
    output: string | null;
    isLoading: boolean;
    isError: boolean;
  }>({ output: null, isLoading: false, isError: false });
  // The minted console URL to surface as a clickable-link fallback
  // when the synchronous pop-up was blocked (null = no fallback pending).
  const [vncFallbackUrl, setVncFallbackUrl] = React.useState<string | null>(null);

  // ── live pickers ─────────────────────────────────────────────────────────────
  // Each is GATED on its dialog being open, so the detail page issues zero picker
  // GETs until the operator opens the matching parameter dialog.
  const dk = dialog?.kind;
  const sid = view.id;
  // Pass the CURRENT flavor so the resize picker excludes it + disables
  // undersized-root-disk targets.
  const flavorsP = usePickerFlavors(dk === "resize", view.overview.flavor);
  const rescueImagesP = usePickerImages(dk === "rescue");
  const rebuildImagesP = usePickerImages(confirm?.kind === "rebuild");
  // Rebuild compatibility: the ROOT boot volume (boot index 0) is
  // the basis for the min_disk check — attached data volumes never satisfy it.
  const bootVol = React.useMemo(() => bootVolumeInfo(view.volumes), [view.volumes]);
  const networksP = usePickerNetworks(dk === "attach-interface");
  const unboundPortsP = usePickerUnboundPorts(dk === "attach-interface");
  const volumesP = usePickerAvailableVolumes(dk === "attach-detach-volume");
  const fipsP = usePickerAvailableFloatingIps(dk === "attach-detach-floating-ip");
  const serverPortsP = usePickerServerPorts(sid, dk === "attach-detach-floating-ip");
  const extNetworksP = usePickerExternalNetworks(dk === "attach-detach-floating-ip");
  const sgP = usePickerSecurityGroups(dk === "manage-security-groups");

  // Dependent subnet pickers — keyed on the dialog's EFFECTIVELY-selected
  // network (attach-interface subnet ← net; external subnet ←
  // extNet). `effectiveValue` resolves the displayed selection so the fetch is
  // correct even before the operator touches the network select.
  const fipMode = (dialogValues.fipMode as string) ?? "existing";
  const attachNet = effectiveValue((dialogValues.net as string) ?? "", networksP.options);
  const extNet = effectiveValue((dialogValues.extNet as string) ?? "", extNetworksP.options);
  const subnetsP = usePickerSubnets(attachNet, dk === "attach-interface");
  const extSubnetsP = usePickerSubnets(
    extNet,
    dk === "attach-detach-floating-ip" && fipMode === "allocate",
  );

  const currentSgNames = React.useMemo(
    () => view.security.map((g) => g.name),
    [view.security],
  );

  // The instance's own fixed IPs that already
  // carry a floating IP — filters the Assign-floating-IP target-port field
  // (see `associatedFixedIpsFromNetworks`'s own doc comment for the "why").
  const associatedFixedIps = React.useMemo(
    () => associatedFixedIpsFromNetworks(view.networks),
    [view.networks],
  );

  // The port field's filter above needs the Networks section's read to have
  // resolved — while it's still loading (or failed), `associatedFixedIps` is
  // indistinguishable from "nothing is taken" and would offer a port that
  // may not be safe. Fold that section's own loading/error into the port
  // picker's state rather than risk it (see `foldNetworksIntoPortPicker`; the
  // resulting block reason is the target-port field's own `errorReason`, which
  // does not blame the port list for the Networks read's failure).
  const serverPortsPForDialog = React.useMemo(
    () =>
      foldNetworksIntoPortPicker(serverPortsP, {
        isLoading: sectionStates.networks.isLoading,
        isError: sectionStates.networks.isError,
      }),
    [serverPortsP, sectionStates.networks.isLoading, sectionStates.networks.isError],
  );

  // Inject live picker data + state into the open dialog's field config. Static
  // fields (text/password) pass through unchanged. (Hydration is wiring, not
  // layout — the dialog markup is untouched.)
  const hydratedDialog = React.useMemo<DialogConfig | null>(
    () =>
      hydrateDialog({
        dialog,
        flavorsP,
        rescueImagesP,
        networksP,
        unboundPortsP,
        subnetsP,
        volumesP,
        fipsP,
        serverPortsP: serverPortsPForDialog,
        extNetworksP,
        extSubnetsP,
        sgP,
        currentSgNames,
        associatedFixedIps,
      }),
    [
      dialog,
      flavorsP,
      rescueImagesP,
      networksP,
      unboundPortsP,
      subnetsP,
      volumesP,
      fipsP,
      serverPortsPForDialog,
      extNetworksP,
      extSubnetsP,
      sgP,
      currentSgNames,
      associatedFixedIps,
    ],
  );

  // ParamDialog seeds its field state ONCE on mount (keyed remount, no reset
  // effect). For dialogs whose initial values arrive async (SG membership),
  // fold that into the key so the dialog remounts with the correct seed once
  // the data lands.
  const dialogKey = !dialog
    ? "dialog-closed"
    : dialog.kind === "manage-security-groups"
      ? `${dialog.kind}:${sgP.groups.map((g) => g[0]).join(",")}|${[...currentSgNames]
          .sort()
          .join(",")}`
      : dialog.kind;

  // Action feedback is owned end-to-end by the global tracked toast
  // (pending → processing → success | error), driven inside the action hooks.
  // The screen fires no optimistic "… requested" toast on trigger, so there is
  // no double-toast; one-shot validation guards below still toast.

  // Lifecycle action: run the live mutation — its tracked toast reports outcome.
  const fireAction = React.useCallback(
    (name: string) => {
      onAction(name);
    },
    [onAction],
  );

  // Confirm submit: Delete / Hard reboot run via the lifecycle loop; Rebuild
  // runs the live parameterized mutation with the chosen image.
  const handleConfirm = React.useCallback(
    (cfg: ConfirmConfig, extra?: { rebuildImageRef?: string }) => {
      if (cfg.kind === "rebuild") {
        const imageRef = extra?.rebuildImageRef;
        if (!imageRef) {
          // One-shot validation guard: nothing was dispatched.
          toast.error(opTitle("error", { verb: VERBS.rebuild, type: "servers", name: view.name }), "No image selected.", { duration: 0 });
          return;
        }
        paramActions.rebuild(imageRef);
        return;
      }
      // Per-row detach / delete confirms. Each is a DATA-class mutation whose
      // outcome is reported by its global tracked toast — we do NOT fire a toast
      // here (only the resolve-id validation guards below). The id is carried on
      // the confirm config from the section row.
      if (cfg.kind === "detachiface") {
        if (!cfg.portId)
          return toast.error(paramActionMessages("detachInterface", view.name).failure, "Could not resolve the interface port.", {
            duration: 0,
          });
        paramActions.detachInterface(cfg.portId);
        return;
      }
      if (cfg.kind === "detachfip") {
        if (!cfg.fipId)
          return toast.error(
            paramActionMessages("disassociateFloatingIp", view.name).failure,
            "Could not resolve the floating IP.",
            { duration: 0 },
          );
        paramActions.disassociateFloatingIp(cfg.fipId);
        return;
      }
      if (cfg.kind === "detachvol") {
        // Belt-and-braces guard: the boot volume's detach control is disabled in
        // the UI, so it never reaches here; a missing volumeId also no-ops safely.
        if (!cfg.volumeId)
          return toast.error(paramActionMessages("detachVolume", view.name).failure, "Could not resolve the volume.", {
            duration: 0,
          });
        paramActions.detachVolume(cfg.volumeId);
        return;
      }
      if (cfg.kind === "delsnap") {
        if (!cfg.imageId)
          return toast.error(paramActionMessages("deleteSnapshot", view.name).failure, "Could not resolve the snapshot.", {
            duration: 0,
          });
        paramActions.deleteSnapshot(cfg.imageId);
        return;
      }
      // delete / hardReboot are parameter-less lifecycle actions — their tracked
      // toast reports the outcome.
      onAction(cfg.kind);
    },
    // `view.name` only names the resource in the failure toasts above, but a
    // rename while the page is open must not leave them naming the old one.
    [onAction, paramActions, view.name],
  );

  // Parameter-dialog submit — routes each dialog kind to its live mutation.
  // The routing itself lives in `_lib/dialog-submit.ts` so it can be tested as
  // shipped (call-site `liveOptions` lookups included) rather than mirrored by
  // a test harness.
  const handleDialogSubmit = React.useCallback(
    (cfg: DialogConfig, values: DialogValues): FieldError | void =>
      submitDialog(cfg, values, {
        actions: paramActions,
        currentSgNames,
        onNoOpSecurityGroups: () =>
          toast.success("No changes", "Security group membership is unchanged."),
      }),
    [paramActions, currentSgNames],
  );

  // Console output — live os-getConsoleOutput tail (read-only, not 202/polled).
  const refreshConsole = React.useCallback(() => {
    setConsoleState((s) => ({ ...s, isLoading: true, isError: false }));
    paramActions
      .fetchConsole(50)
      .then((output) => setConsoleState({ output, isLoading: false, isError: false }))
      .catch(() =>
        setConsoleState((s) => ({ output: s.output, isLoading: false, isError: true })),
      );
  }, [paramActions]);

  // Fetch the log the first time the Console Output section
  // opens, instead of leaving the "No console output to show." empty state
  // standing in for data that was never requested. Guarded by a REF, not by
  // `refreshConsole` staying out of the dependency array: `paramActions` is a
  // fresh object every render (`useServerParamActions`'s own `return {...}`,
  // not memoized), so `refreshConsole`'s `useCallback([paramActions])` identity
  // churns on every render too — an effect keyed on it would refire on every
  // unrelated re-render while the section stays open, a request storm. The ref
  // flips once and never resets, so it also does not refetch on a later
  // close/reopen — Refresh (already wired) is the re-read path for that.
  const consoleFetchedRef = React.useRef(false);
  React.useEffect(() => {
    if (openSections.includes("console") && !consoleFetchedRef.current) {
      consoleFetchedRef.current = true;
      refreshConsole();
    }
  }, [openSections, refreshConsole]);

  // Graphical (noVNC) console: open the blank tab SYNCHRONOUSLY
  // (still inside the triggering click's gesture — a click handler's call
  // stack IS a user gesture, whether it fires from the header's primary
  // Console button or the Console Output section's "Open graphical (noVNC)"
  // button; there is no confirm step between the click and this call), then
  // mint the one-time session URL and redirect that handle. Popup blockers
  // cancel a `window.open` fired from inside the mint's `.then()`.
  // A blocked tab and a mint failure both toast under the same title;
  // a mint failure surfaces the backend fault verbatim (formatServiceError) — there
  // is no persistent state here to carry an inline error.
  const handleOpenVncConsole = React.useCallback(() => {
    // Clear any prior fallback link from an earlier blocked attempt.
    setVncFallbackUrl(null);
    openVncConsoleFlow(
      () => {
        const win = window.open("", "_blank");
        // Sever the reverse reference (reverse-tabnabbing hardening) without
        // losing OUR handle — `"noopener"` passed to window.open() would make
        // it return null, which defeats the synchronous-open pattern.
        if (win) win.opener = null;
        return win;
      },
      () => paramActions.openVncConsole(),
      (url) => {
        // Pop-up blocked, but the URL still minted: surface a clickable-link
        // fallback (a real anchor the user opens with a fresh gesture, which
        // blockers never intercept) instead of a dead-end "blocked" message.
        setVncFallbackUrl(url);
        toast.error(
          "Could not open the console",
          "Your browser blocked the pop-up — use the “Open console” link in the console panel.",
          { duration: 0 },
        );
      },
      (err) => {
        toast.error("Could not open the console", formatServiceError(err), { duration: 0 });
      },
    );
  }, [paramActions]);

  const vncGate = vncConsoleGate({
    status: view.status,
    locked: view.locked,
    actionRequiredKind: view.actionRequiredKind,
  });

  const backButton = (
    <DetailBackLink label="Back to Instances" onClick={() => router.push("/servers")} />
  );

  if (pageState === "loading") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailSkeleton />
      </div>
    );
  }

  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailNotFound
          title="Instance not found"
          body="No instance with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel="Back to Instances"
          onBack={() => router.push("/servers")}
        />
      </div>
    );
  }

  if (pageState === "error") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailLoadError
          title="Couldn’t load this instance"
          body="The compute service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Instances"
          onRetry={onRetryPrimary}
          onBack={() => router.push("/servers")}
        />
      </div>
    );
  }

  // Each sub-resource section carries its OWN loading/error state; Overview
  // rides the (already-ready-by-here) primary read, via a synthetic always-
  // ready SectionRead — same "state slot exists, page-level loading covers
  // it" shape as networks/k8s.
  // Accordion meta-count is suppressed until the owning section is "ready"
  // (images/security-groups form) so a loading/errored section never shows a
  // stale or zero count.
  // Map this page's SectionRead shape onto the shared section-state union so the
  // meta-count routes through the one `readyMeta` gate. A section with no read
  // (undefined) counts as "ready".
  const secReadState = (s?: SectionRead): SectionReadState =>
    s?.isLoading ? "loading" : s?.isError ? "error" : "ready";

  // Derived metadata-dialog state (kept out of the JSX for readability).
  const metaRemove = metaDialog;
  const sections: Section[] = [
    {
      id: "overview",
      label: "Overview",
      icon: "grid",
      // The accordion meta slot carries NOTHING beside a section title.
      meta: "",
      errorLabel: "overview",
      // The Description Edit affordance opens an inline-edit dialog. It stays
      // disabled only when actions are blocked (no write endpoint).
      body: (
        <OverviewSection
          view={view}
          blocked={actionsMode === "blocked"}
          onEdit={openEditDialog}
          admin={admin}
          onViewFlavor={flavorRow ? openViewFlavor : undefined}
          onViewKeyPair={keypairRow ? openViewKeyPair : undefined}
        />
      ),
      state: { isLoading: false, isError: false, refetch: onRetryPrimary },
    },
    {
      id: "security",
      label: "Security",
      icon: "shield",
      meta: readyMeta(secReadState(sectionStates.security), view.security.length),
      errorLabel: "security",
      body: <SecuritySection view={view} />,
      state: sectionStates.security,
      columns: SECURITY_RULE_COLUMNS,
    },
    {
      id: "networks",
      label: "Networks",
      icon: "net",
      meta: readyMeta(secReadState(sectionStates.networks), view.networks.length),
      errorLabel: "networks",
      body: <NetworksSection view={view} onConfirm={openConfirm} onDialog={openDialog} actionsMode={actionsMode} />,
      state: sectionStates.networks,
      columns: NETWORKS_SKELETON_COLUMNS,
      actionCount: 1,
    },
    {
      id: "volumes",
      label: "Volumes",
      icon: "vol",
      meta: readyMeta(secReadState(sectionStates.volumes), view.volumes.length),
      errorLabel: "volumes",
      body: (
        <VolumesSection
          view={view}
          onConfirm={openConfirm}
          onDialog={openDialog}
          onResize={openResizeVolume}
          actionsMode={actionsMode}
        />
      ),
      state: sectionStates.volumes,
      columns: VOLUMES_SKELETON_COLUMNS,
      actionCount: 2,
    },
    {
      // Metadata is its OWN section, between Volumes and Snapshots. It rides the
      // PRIMARY server read (Nova returns `metadata` with the server), so it
      // takes the same synthetic always-ready SectionRead Overview uses.
      id: "metadata",
      label: "Metadata",
      icon: "tag",
      meta: readyMeta("ready", view.overview.metadata.length),
      errorLabel: "metadata",
      body: (
        <MetadataSection
          view={view}
          actionsMode={actionsMode}
          metadataActions={metadataActions}
          onRemove={openRemoveMeta}
        />
      ),
      // Metadata's own KeyValueSection owns its skeleton (this section's read
      // never actually enters "loading" — see the synthetic SectionRead above)
      // — so there is no SubResourceTable column geometry to hand SectionState.
      state: { isLoading: false, isError: false, refetch: onRetryPrimary },
    },
    {
      id: "snapshots",
      label: "Snapshots",
      icon: "camera",
      meta: readyMeta(secReadState(sectionStates.snapshots), view.snapshots.length),
      errorLabel: "snapshots",
      body: <SnapshotsSection view={view} onConfirm={openConfirm} onDialog={openDialog} actionsMode={actionsMode} />,
      state: sectionStates.snapshots,
      columns: SNAPSHOTS_SKELETON_COLUMNS,
      actionCount: 1,
    },
    {
      id: "actionlog",
      label: "Action Log",
      icon: "actionlog",
      meta: readyMeta(secReadState(sectionStates.actionlog), view.actionLog.length),
      errorLabel: "action log",
      body: <ActionLogSection view={view} />,
      state: sectionStates.actionlog,
    },
    {
      id: "console",
      label: "Console Output",
      icon: "console",
      meta: "text · noVNC",
      errorLabel: "console output",
      body: (
        <ConsoleSection
          output={consoleState.output}
          isLoading={consoleState.isLoading}
          isError={consoleState.isError}
          onRefresh={refreshConsole}
          vncEnabled={vncGate.enabled}
          vncReason={vncGate.reason}
          onOpenVnc={handleOpenVncConsole}
          vncFallbackUrl={vncFallbackUrl}
        />
      ),
    },
  ];

  // Fault slot above the sections. There is no page-level "some sections failed
  // to load" banner (per-section error slots only, as on the Networks detail);
  // a failed sub-read surfaces ONLY in that section's own
  // SectionState error slot + Retry, never an aggregate banner above the accordion.
  const faultSlot = view.status === "action-required" ? (
    // The action-required bucket collapses VERIFY_RESIZE and RESCUE. The bar
    // renders by kind — resize offers Confirm/Revert, rescue offers Unrescue —
    // each routed to its live exit handler (itself a tracked action → ACTIVE/
    // SHUTOFF, whose global toast reports the outcome — no toast fired here).
    <ActionRequiredBar
      kind={view.actionRequiredKind ?? "resize"}
      onResolve={(verb) => {
        if (verb === "Unrescue") paramActions.unrescue();
        else if (verb.startsWith("Confirm")) paramActions.confirmResize();
        else paramActions.revertResize();
      }}
    />
  ) : view.status === "error" && view.fault ? (
    <FaultPanel fault={view.fault} />
  ) : null;

  return (
    <div className={styles.container}>
      {backButton}

      <DetailHeader
        icon={<Glyph name="vm" size={26} strokeWidth={1.6} />}
        title={view.name}
        {...statusHeaderProps(view.status, busyLabel, view.actionRequiredKind)}
        id={view.id}
        idNoun="instance"
        badges={view.locked ? <LockBadge reason={view.lockedReason} /> : undefined}
        actions={
          <ActionBar
            ref={actionBarRef}
            view={view}
            actionsMode={actionsMode}
            session={session}
            onAction={fireAction}
            onConfirm={openConfirm}
            onDialog={openDialog}
            onEditTags={openEditTags}
            onConsole={handleOpenVncConsole}
          />
        }
      />

      {faultSlot}

      <Accordion
        type="multiple"
        value={openSections}
        onValueChange={setOpenSections}
      >
        {sections.map((section) => (
          <AccordionItem
            key={section.id}
            value={section.id}
            id={`section-${section.id}`}
          >
            <AccordionTrigger meta={section.meta}>
              <span className={styles.sectionIcon}>
                <Glyph name={section.icon} size={18} strokeWidth={1.6} />
              </span>
              <span>{section.label}</span>
            </AccordionTrigger>
            <AccordionContent>
              {section.state ? (
                <SectionState
                  state={secReadState(section.state)}
                  label={section.errorLabel}
                  onRetry={section.state.refetch}
                  columns={section.columns}
                  actionCount={section.actionCount}
                >
                  {section.body}
                </SectionState>
              ) : (
                section.body
              )}
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>

      <ServerConfirm
        key={confirm?.kind ?? "confirm-closed"}
        config={confirm}
        rebuildImages={rebuildImagesP}
        bootVolGb={bootVol?.gb ?? 0}
        rootDevice={bootVol?.device ?? "/dev/vda"}
        onClose={() => setConfirm(null)}
        onConfirm={handleConfirm}
        onCloseAutoFocus={restoreTriggerFocus}
      />
      <EditTagsDialog
        tags={view.overview.tags}
        open={editTagsOpen}
        onClose={() => setEditTagsOpen(false)}
        onSubmit={(tags) => paramActions.setTags(tags)}
        onCloseAutoFocus={restoreTriggerFocus}
      />
      <ParamDialog
        key={dialogKey}
        config={hydratedDialog}
        instanceName={view.name}
        onClose={() => {
          setDialog(null);
          setDialogValues({});
        }}
        onSubmit={handleDialogSubmit}
        onValuesChange={setDialogValues}
        onCloseAutoFocus={restoreTriggerFocus}
      />

      {/* --------------------------- Remove metadata --------------------------- */}
      <ConfirmDialog
        open={metaRemove != null}
        onOpenChange={(o) => { if (!o) setMetaDialog(null); }}
        tone="destructive"
        verb={VERBS.remove}
        resourceType="metadata"
        targets={metaRemove ? [{ id: metaRemove.key, name: metaRemove.key }] : []}
        consequence={
          metaRemove
            ? `Removes the metadata pair ${metaRemove.key} = ${metaRemove.value} from this instance.`
            : undefined
        }
        onCloseAutoFocus={restoreTriggerFocus}
        onConfirm={() => metaRemove && metadataActions.removeMetadata(metaRemove.key)}
      />

      {/* ------------------- Flavor / Key Pair View details ------------------ */}
      {/* The shared dialogs, unchanged — this screen supplies the row and the
          same Launch deep-link the Flavors list uses. */}
      <ViewFlavorDialog
        open={viewFlavorOpen && flavorRow != null}
        onClose={() => setViewFlavorOpen(false)}
        flavor={flavorRow}
        taxonomyAbsent={flavorTaxonomyAbsent}
        onLaunch={(f) => {
          if (!canLaunchFlavor(f)) return;
          router.push(`/servers/new?flavor=${encodeURIComponent(f.id)}`);
        }}
      />
      <ViewKeyPairDialog
        open={viewKeyPairOpen && keypairRow != null}
        onClose={() => setViewKeyPairOpen(false)}
        keypair={keypairRow}
        admin={admin}
      />

      {/* ------------------------ Volumes → Resize -------------------------- */}
      {/* The shared volume-action dialog, unchanged. Its outcome rides the same
          tracked toast + transition poll every other volume action uses; the
          section's row settles when the invalidation lands. */}
      <VolumeActionDialog
        config={resizeVolume}
        onClose={() => setResizeVolume(null)}
        onSubmit={(key, values) =>
          resizeVolumeId && resizeVolumeFacts
            ? onVolumeAction({ key, volumeId: resizeVolumeId, facts: resizeVolumeFacts, values })
            : Promise.resolve(undefined)
        }
      />
    </div>
  );
}

/* --------------------------------- wrapper -------------------------------- */

export function ServerDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";

  const { session, resolved } = useAuthenticatedSession();


  // Primary read (header/overview/fault + gate) and the independent section reads.
  const primary = useServerDetail(id);
  const security = useServerSecurity(id, primary.securityGroupNames);
  const networks = useServerNetworks(id);
  const volumes = useServerVolumes(id);
  // Volumes CURRENTLY attached to this server, each paired with WHEN that
  // attachment began — the boot-from-volume half of the Snapshots join
  // (image → backing Cinder snapshot → source volume → attached server,
  // gated on the attachment PREDATING the snapshot; see
  // `_lib/snapshot-join.ts`). Composed from Volumes' ALREADY-fetched rows
  // rather than `useServerSnapshots` firing its own Nova attachment read
  // (the duplicate-fetch shape the Overview floating IP also avoids).
  const serverVolumes = React.useMemo(
    () =>
      volumes.rows
        .filter((r): r is typeof r & { volumeId: string } => Boolean(r.volumeId))
        .map((r) => ({ id: r.volumeId, attachedAt: r.attachedAt })),
    [volumes.rows],
  );
  // The name goes in for the compound rows' Source Instance row only — it is
  // this page, so no lookup is needed and no read is added.
  const snapshots = useServerSnapshots(id, serverVolumes, primary.header?.name);
  const actionLog = useServerActionLog(id);

  // Best-effort actor-id → username enrichment for the Action Log. Layered on
  // top of the (independent) action-log query: if the Keystone lookup is
  // forbidden or fails, the map is empty and actors fall back to the raw id.
  const actorIds = React.useMemo(
    () =>
      actionLog.rows
        .map((r) => r.actorId)
        .filter((v): v is string => Boolean(v)),
    [actionLog.rows],
  );
  const actorNames = useActorNames(actorIds);

  // Live action loops: the parameter-LESS lifecycle loop (start/stop/…/delete)
  // and the parameter-collecting loop (resize/rescue/rebuild/attach/…). Both
  // share the same optimistic → poll → settle pattern and the same
  // ["server-detail"] invalidation, so they reconcile from one Nova truth read.
  // Every dispatched action drives ONE global tracked toast
  // (pending → processing → success | error, the surfaced Nova fault); the
  // instance NAME flows into both hooks for the toast copy ("Stopping web-01").
  const serverName = primary.header?.name ?? "";
  const actions = useServerActions(id, serverName, () => router.push("/servers"));
  const paramActions = useServerParamActions(id, serverName);
  const metadataActions = useServerMetadataActions(id, serverName);
  // Volume actions reachable from the Volumes section (Resize / os-extend) go
  // through the shared router, so they behave identically to the same action
  // taken on the Volumes screens.
  const onVolumeAction = useVolumeActionRouter();

  // Flavor / Key Pair detail reads for Overview's View-details dialogs. The
  // flavor joins the flavor catalogue BY NAME (Nova's embedded server flavor
  // carries no id at our microversion — see `useFlavorRowByName`); the key pair
  // is a single per-name GET. Neither can fault the page: an unresolved one
  // just leaves its value as plain text.
  const flavorDetail = useFlavorRowByName(primary.header?.overview.flavor.name);
  const keypairDetail = useKeypairDetail(primary.header?.overview.keyPair?.name);

  // Optimistically force the transitioning badge while a TRANSITION-class action
  // (from either loop) is in flight, overriding the (possibly stale) polled
  // status until it reconciles.
  const optimistic = actions.pending != null || paramActions.pending != null;
  const busyLabel =
    actions.pendingLabel ??
    paramActions.pending ??
    (primary.gate?.taskState
      ? primary.gate.taskState
          .replace(/_/g, " ")
          .replace(/^./, (c) => c.toUpperCase())
      : undefined);

  const view = React.useMemo<ServerDetailView>(() => {
    if (!primary.header) return emptyView(id);
    const h = primary.header;
    return {
      id: h.id,
      ownerProjectId: h.ownerProjectId,
      name: h.name,
      status: optimistic ? "transitioning" : h.status,
      actionRequiredKind: h.actionRequiredKind,
      locked: h.locked,
      lockedReason: h.lockedReason,
      fault: h.fault,
      // The "Image" value is the one Overview field that needs BOTH reads: for a
      // volume-backed instance (every instance this product creates) Nova has no
      // image ref, and the answer lives on the boot volume — see
      // `resolveBootSource`. Merged here, where both reads are in hand.
      //
      // The Floating IP value works the same way:
      // `resolveOverviewFloatingIp` composes it from `useServerNetworks`'s OWN
      // Neutron read — NOT a second fetch — so it can never disagree with the
      // Networks section on this same screen, and distinguishes "the read
      // failed/is still loading" from "the instance genuinely has none" (see
      // that function's doc comment for why the distinction matters).
      overview: {
        ...h.overview,
        image: resolveBootSource(h.overview.image, volumes.rows),
        ...resolveOverviewFloatingIp(
          networks.ports,
          networks.floatingIps,
          networks.isLoading,
          networks.isError,
        ),
      },
      security: security.rows,
      networks: networks.rows,
      volumes: volumes.rows,
      snapshots: snapshots.rows,
      actionLog: actionLog.rows.map((row) => ({
        ...row,
        actor: row.actorId
          ? resolveActorName(row.actorId, actorNames, row.actor)
          : row.actor,
      })),
    };
  }, [
    primary.header,
    optimistic,
    id,
    security.rows,
    networks.rows,
    networks.ports,
    networks.floatingIps,
    networks.isLoading,
    networks.isError,
    volumes.rows,
    snapshots.rows,
    actionLog.rows,
    actorNames,
  ]);

  const onAction = React.useCallback(
    (name: string) => {
      // Lifecycle actions run through the action loop; names without a
      // wired handler (deferred parameter dialogs) are disabled in the bar, so
      // this is a safe no-op for them.
      actions.run(name);
    },
    [actions],
  );

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="servers">
      <ServerDetailScreen
        view={view}
        pageState={primary.pageState}
        actionsMode="live"
        busyLabel={view.status === "transitioning" ? busyLabel : undefined}
        onAction={onAction}
        paramActions={paramActions}
        metadataActions={metadataActions}
        onVolumeAction={onVolumeAction}
        onRetryPrimary={primary.refetch}
        session={deriveEditGateSession(session)}
        admin={isAdminRoles(session?.roles)}
        flavorRow={flavorDetail.row}
        flavorTaxonomyAbsent={flavorDetail.taxonomyAbsent}
        keypairRow={keypairDetail.row}
        sectionStates={{
          security: { isLoading: security.isLoading, isError: security.isError, refetch: security.refetch },
          networks: { isLoading: networks.isLoading, isError: networks.isError, refetch: networks.refetch },
          volumes: { isLoading: volumes.isLoading, isError: volumes.isError, refetch: volumes.refetch },
          // Snapshots' OWN read (Glance + Cinder) can succeed while its join
          // input — Volumes' attachment data, `serverVolumes` above — is
          // still loading or failed. Without this, a Volumes read that hasn't
          // settled yet (or never settles) reads as `isLoading: false,
          // isError: false, rows: []` here — the empty state standing in for
          // data that was never read. So this section's read state is the
          // UNION of both queries — loading/erroring together — and Retry
          // retries both (mirrors `resolveOverviewFloatingIp`'s precedent of
          // never letting a composed section report "ready" off an unsettled
          // sibling read, without collapsing loading and error into one flag).
          snapshots: {
            isLoading: snapshots.isLoading || volumes.isLoading,
            isError: snapshots.isError || volumes.isError,
            refetch: () => {
              snapshots.refetch();
              volumes.refetch();
            },
          },
          actionlog: { isLoading: actionLog.isLoading, isError: actionLog.isError, refetch: actionLog.refetch },
        }}
      />
      {/* The rescue password is always Nova's to generate — the dialog does not
          ask for one. Nova hands it back once and keeps no copy, so it gets the
          same one-time reveal as a generated key pair or a transfer auth key,
          with the interlock that makes closing it by accident impossible. It
          opens off the 200, while the instance is still on its way to RESCUE:
          the password matters even if that transition never lands. */}
      {paramActions.rescuePassword ? (
        <SecretReveal
          open
          onClose={paramActions.clearRescuePassword}
          title="Rescue password generated"
          icon={<Glyph name="shield" size={22} strokeWidth={1.7} />}
          meta={[{ label: "Instance", value: serverName || id }]}
          secret={paramActions.rescuePassword}
          secretLabel="Rescue password"
          warning="The rescue password is shown only once and can’t be retrieved. Save it before closing. Otherwise, use another sign-in method, or exit and re-enter rescue mode to generate a new password."
          acknowledgeLabel="I’ve saved the rescue password and understand it can’t be shown again."
          doneLabel="Done"
        />
      ) : null}
    </ConsoleShell>
  );
}
