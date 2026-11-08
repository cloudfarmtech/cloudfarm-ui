"use client";

/**
 * VolumesDetailClient.tsx — Volume (Cinder) detail screen.
 *
 * Driven by `useVolumeDetail(id)` (Cinder getVolume + snapshots + backups +
 * encryption, with the Nova attachment NAME JOIN) and the volume action router
 * (the shared VolumeActionDialog submits to Cinder/Nova calls). The primary read
 * drives the page state; `?admin=1` toggles admin mode (admin actions +
 * the attachment Host column).
 *
 * PER-SECTION STATE: the detail screen accepts a `sectionStates` map
 * keyed by section id. `useVolumeDetail` attributes each section from its
 * backing read (snapshots/backups/encryption from their own settled sub-reads;
 * overview/attachments/metadata from the primary volume read), so a
 * single failed sub-read shows that section's "Couldn’t load …" slot instead of
 * degrading to empty. A Nova name-join miss does NOT flip attachments to error.
 */

import * as React from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";

import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { VERBS } from "@/lib/notifications";
import { ConfirmDialog, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { cn } from "@/lib/utils";
import { copyToClipboard } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";
import { qk } from "@/lib/query-keys";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import subTableStyles from "@/components/patterns/SubResourceTable.module.css";
import { SectionState } from "@/components/patterns/SectionState";
import { KeyValueSection } from "@/components/patterns/KeyValueSection";
import { ResourceLink } from "@/components/patterns/cells";
import {
  MissDash,
  ValueAZ,
  ValueBoolean,
  ValueCell,
  ValueDateTime,
  ValueLink,
  ValueLinkButton,
  ValueMono,
  ValueText,
} from "@/components/patterns/ValueCell";

import { readyMeta, type SectionState as SectionReadState, type SectionStateMap } from "@/lib/async-state";
import type { EditGateSession } from "@/lib/resource-edit-gate";
import { deriveEditGateSession } from "../../_components/_lib/list-adapter";
import { volumeDeleteGate } from "../../_components/_lib/volume-edit-gate";
import { LOCK_REASON_SHORT } from "@/lib/notifications/copy";

import { Glyph } from "@/components/icons";
import { DetailField } from "./detail-field";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections, type DetailSection } from "./detail-chrome";
import {
  type PageState,
  type VolumeDetailView,
} from "./volume-detail-view";
import {
  type DialogLiveOptions,
  type VolumeActionKey,
  type VolumeDialogConfig,
  type VolumeFacts,
  VolumeActionDialog,
  VolumeGlyph,
  buildVolumeMenu,
  dialogConfig,
  eligible,
  isError,
  isProgress,
  menuReason,
  reason,
} from "@/app/[type]/_components/volume-actions";
import { volumeStatusLabel } from "@/app/[type]/_components/volume-config";
import { BackupStatusCell, IncrementalCell } from "@/app/[type]/_components/backup-cells";
import { SnapshotStatusCell } from "@/app/[type]/_components/snapshot-cells";
import { ViewSnapshotDialog } from "@/app/[type]/_components/ViewSnapshotDialog";
import {
  CreateVolumeFromSnapshotDialog,
  type CreateVolumeValues,
} from "@/app/[type]/_components/CreateVolumeFromSnapshotDialog";
import { useVolumeDetail } from "@/hooks/use-volume-detail";
import {
  useVolumeActionRouter,
  useActionDialogOptions,
  useVolumeTransfer,
} from "@/hooks/use-volume-actions";
import type { Transfer } from "@/lib/openstack/cinder";
import { useVolumeMetadataActions } from "@/hooks/use-volume-metadata-actions";
import { useSnapshotActions } from "@/hooks/use-snapshot-actions";
import { useBackupActions } from "@/hooks/use-backup-actions";
import type { VolumeMetaPair } from "./volume-detail-view";
import styles from "../resource-detail.module.css";
import vstyles from "./volumes-detail.module.css";

/* ------------------------------- status badge ----------------------------- */

// Terminal-good Cinder statuses that render green; every other non-progress /
// non-error status (unknown / operator-specific) falls through to the neutral
// grey dot, so an unmapped state is never mis-read as healthy (mirrors the
// volumes-list VolumeStatusCell four-bucket model: progress / error /
// terminal-good / unknown→neutral).
const TERMINAL_GOOD_STATUSES: ReadonlySet<string> = new Set(["available", "in-use"]);

function statusKindOf(status: string): "success" | "progress" | "error" | "neutral" {
  return isProgress(status)
    ? "progress"
    : isError(status)
      ? "error"
      : TERMINAL_GOOD_STATUSES.has(status)
        ? "success"
        : "neutral";
}

/* ----- fallbacks (used only when the read carries no encryption rows) ------ */

const STATIC_ENCRYPTION: VolumeMetaPair[] = [
  { key: "Provider", value: "luks" },
  { key: "Cipher", value: "aes-xts-plain64" },
  { key: "Key size", value: "256" },
  { key: "Control location", value: "front-end" },
];

function AsyncInstanceName({
  id,
  name,
  asValue,
}: {
  id: string;
  name: string;
  /** Overview value slot → the ValueCell link; table cell → the SubResourceTable link. */
  asValue?: boolean;
}) {
  const [resolved, setResolved] = React.useState(false);
  React.useEffect(() => {
    const t = window.setTimeout(() => setResolved(true), 500);
    return () => window.clearTimeout(t);
  }, []);
  if (!resolved) {
    // The shimmer/radius come from the detail-kit's shared skeleton class —
    // the same `.skel` every DetailSkeleton bar on these pages uses — and the
    // module class only sizes it to the instance-name line it stands in for.
    return (
      <span
        role="status"
        className={cn(styles.skel, vstyles.attachSkeleton)}
        aria-label="Resolving instance name"
        title="Resolving instance name…"
      />
    );
  }
  if (asValue) {
    return <ValueLink href={`/servers/${id}`} value={name} title={`Open instance ${name}`} />;
  }
  return <ResourceLink href={`/servers/${id}`} name={name} />;
}

function SpecRow({ k, v, mono, first }: { k: string; v: string; mono?: boolean; first?: boolean }) {
  return (
    <div className={cn(vstyles.specRow, first && vstyles.specRowFirst)}>
      <span className={vstyles.specKey}>{k}</span>
      <span className={cn(vstyles.specValue, mono && vstyles.specValueMono)}>{v}</span>
    </div>
  );
}

/** A spec row whose value is an arbitrary node (e.g. a copyable mono ID). */
function SpecNodeRow({ k, children, first }: { k: string; children: React.ReactNode; first?: boolean }) {
  return (
    <div className={cn(vstyles.specRow, first && vstyles.specRowFirst)}>
      <span className={vstyles.specKey}>{k}</span>
      <span className={vstyles.specValue}>{children}</span>
    </div>
  );
}

const COPY_REVERT_MS = 1400;

/** Copyable mono identifier — the transfer ID affordance. Click copies the value
 *  and flips to a check glyph for ~1.4s (mirrors DetailHeader's copy behaviour,
 *  reusing the single `copy` glyph home). */
function CopyId({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = () => {
    copyToClipboard(value);
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPY_REVERT_MS);
  };
  return (
    <span className="inline-flex items-center gap-[var(--space-2)]">
      <span className={vstyles.specValueMono}>{value}</span>
      <IconButton size="sm" variant="ghost" label={copied ? "Copied" : label} title={copied ? "Copied" : label} onClick={copy}>
        <Glyph name={copied ? "check" : "copy"} size={14} strokeWidth={1.7} />
      </IconButton>
    </span>
  );
}

/* --------------------------------- screen --------------------------------- */

interface Toggles {
  blocked: boolean;
  admin: boolean;
  pageState: PageState;
  /** Ownership/policy session facts for `volumeDeleteGate`. See
   *  `src/app/[type]/_components/_lib/volume-edit-gate.ts`. */
  session: EditGateSession;
}

function VolumesDetailScreen({
  view,
  toggles,
  onBack,
  onAction,
  dialogLive,
  onRetry,
  retry,
  sectionStates,
  onDeleteSnapshot,
  onCreateVolumeFromSnapshot,
  onDeleteBackup,
  onAddMetadata,
  onEditMetadata,
  onRemoveMetadata,
  transfer,
  transferState,
  onRetryTransfer,
}: {
  view: VolumeDetailView;
  toggles: Toggles;
  onBack: () => void;
  /** The volume's pending transfer (while `awaiting-transfer`). */
  transfer?: Transfer | null;
  /** The pending-transfer section's own read state (its own query). */
  transferState?: "loading" | "error" | "ready";
  /** Refetch the pending-transfer list — wired to that section's Retry. */
  onRetryTransfer?: () => void;
  /** Refetch the live detail read — wired to every section's Retry button. */
  onRetry?: () => void;
  /** Per-section retry; each section refetches only the read that
   *  failed, never the whole detail query. */
  retry?: { snapshots: () => void; backups: () => void; encryption: () => void };
  /** Per-section settled state, fed from each sub-read. */
  sectionStates?: SectionStateMap;
  /** Action submit (Cinder/Nova). When omitted, the action dialog has no submit handler. */
  onAction?: (input: {
    key: VolumeActionKey;
    volumeId: string;
    facts: VolumeFacts;
    values: Record<string, string | number | boolean | undefined>;
  }) => Promise<{ transferId?: string; authKey?: string; tracked?: boolean } | void>;
  dialogLive?: DialogLiveOptions;
  /** Delete one snapshot — the Cinder call (the SAME removeSnapshots the
   *  /volume-snapshots list uses). Row trash opens a DELETE confirm, never the
   *  create dialog. */
  onDeleteSnapshot?: (targets: ConfirmTarget[]) => void;
  /** Provision a new volume from one of this volume's snapshots — the SAME
   *  tracked Cinder create the /volume-snapshots list fires, reached from the
   *  snapshot's own View dialog. */
  onCreateVolumeFromSnapshot?: (values: CreateVolumeValues) => void;
  /** Delete one backup — the Cinder call (the SAME removeBackups the /backups
   *  list uses). */
  onDeleteBackup?: (targets: ConfirmTarget[]) => void;
  /** Add one metadata pair (POST /metadata — merge). Resolves/rejects so the
   *  in-row editor can stay open on failure. */
  onAddMetadata?: (key: string, value: string) => Promise<unknown>;
  /** Edit one metadata key's value (PUT /metadata/{key} — value-only). */
  onEditMetadata?: (key: string, value: string) => Promise<unknown>;
  /** Remove one metadata key (DELETE /metadata/{key}; 404 benign). */
  onRemoveMetadata?: (key: string) => void;
}) {
  const [dialog, setDialog] = React.useState<VolumeDialogConfig | null>(null);
  const [delSnapshot, setDelSnapshot] = React.useState<ConfirmTarget | null>(null);
  // The snapshot whose View dialog is open, and the one a "Create volume" from
  // inside that dialog is about to restore — the same two-step handoff the
  // /volume-snapshots list controller makes (View closes, create opens).
  const [viewSnapshot, setViewSnapshot] = React.useState<VolumeDetailView["snapshots"][number] | null>(null);
  const [createFromSnapshot, setCreateFromSnapshot] = React.useState<VolumeDetailView["snapshots"][number] | null>(null);
  const [delBackup, setDelBackup] = React.useState<ConfirmTarget | null>(null);
  // Metadata's only dialog: the destructive Remove confirm. Add/Edit happen in
  // the row (KeyValueSection owns that state internally).
  const [metaDialog, setMetaDialog] = React.useState<
    { kind: "remove"; key: string; value: string } | null
  >(null);
  // The Cancel transfer confirm (plain ConfirmDialog, primary).
  const [cancelTransferOpen, setCancelTransferOpen] = React.useState(false);
  const [openSections, setOpenSections] = React.useState<string[]>(["overview"]);
  // Auto-expand the Pending transfer section when the volume flips
  // to `awaiting-transfer` so the operator sees the transfer + Cancel action
  // without a click. An EFFECT (not the useState initializer) is required: the
  // screen first mounts during the primary read's loading state with the empty
  // placeholder view (status "available"), so a once-at-mount initializer would
  // freeze collapsed and — since the Accordion unmounts collapsed content — the
  // Cancel action would never render until a manual expand. One-shot per episode
  // (guarded by a ref) so it never re-opens after the operator collapses it, and
  // re-arms once the volume leaves `awaiting-transfer`.
  const autoExpandedTransfer = React.useRef(false);
  const isAwaitingTransfer = view.status === "awaiting-transfer";
  React.useEffect(() => {
    if (isAwaitingTransfer && !autoExpandedTransfer.current) {
      autoExpandedTransfer.current = true;
      setOpenSections((prev) => (prev.includes("transfer") ? prev : [...prev, "transfer"]));
    } else if (!isAwaitingTransfer) {
      autoExpandedTransfer.current = false;
    }
  }, [isAwaitingTransfer]);

  // Navigation-only action (Clone volume deep-links to the create screen — see
  // `openAct` below); every other action opens a dialog via `setDialog`.
  const router = useRouter();

  const { blocked, admin, pageState, session } = toggles;
  const status = view.status;
  const attached = view.attachments.length > 0;
  const detached = !attached;
  const progress = isProgress(status);
  const error = isError(status);

  const facts: VolumeFacts = {
    name: view.name,
    size: view.size,
    status,
    attached,
    bootable: view.bootable,
    hasSnapshots: view.snapshots.length > 0,
    latestSnapshotSize: view.latestSnapshotSize,
    latestSnapshotName: view.latestSnapshotName,
    latestSnapshotCreated: view.latestSnapshotCreated,
    volumeType: view.voltype,
    // Feeds the volume-scoped Create backup dialog's Incremental
    // gate. `view.backupBase` is computed from this volume's loaded backups.
    backupBase: view.backupBase,
    desc: view.description,
    attachments: view.attachments.map((a) => ({ server_id: a.serverId, serverName: a.serverName, device: a.device })),
    metadata: view.metadata,
  };

  type GateKey = "attach" | "detach" | "extend" | "snapshot" | "edit" | "delete" | "bootable";
  const gate = (key: GateKey): { ok: boolean; reason?: string } => {
    // `awaiting-transfer` counts as a progress status, but nothing is running:
    // the volume sits there until the receiving project accepts or the transfer
    // is cancelled. "Wait for the current operation to finish" told the operator
    // to wait for something that never finishes on its own.
    if (status === "awaiting-transfer")
      return { ok: false, reason: "This volume is offered for transfer. Cancel the transfer to use it again." };
    if (progress) return { ok: false, reason: "Wait for the current operation to finish" };
    switch (key) {
      case "attach": return { ok: detached, reason: "Attach is available when the volume is detached (Available)" };
      // Defers to the shared `eligible("detach", …)` predicate so the inline
      // button and the More menu / list row menu agree. A bare `attached` check
      // would miss `bootable`: a bootable+attached volume (the instance's root
      // device) would reach a full confirm dialog and hit Nova's 400 "Cannot
      // detach a root device volume".
      case "detach": return {
        ok: eligible("detach", facts),
        reason: reason("detach", facts) === "boot volume"
          ? "The boot volume can’t be detached"
          : "Detach is available only when the volume is In use",
      };
      case "extend": return { ok: status === "available" || status === "in-use", reason: "Extend is available only when the volume is Available or In use" };
      case "snapshot": return { ok: status === "available" || status === "in-use", reason: "Snapshot is available when Available (force when In use)" };
      // Gates through the shared `eligible("edit", …)` (always true outside a
      // transitional status — Cinder's name/description update isn't
      // state-restricted), the same predicate the More→Edit menu item uses, so
      // the inline control and More→Edit agree.
      case "edit": return { ok: eligible("edit", facts), reason: "Editing is unavailable in this state" };
      case "delete": return { ok: status === "available" || error, reason: "Detach the volume before deleting it" };
      case "bootable": return { ok: eligible("bootable", facts), reason: "Detach the volume before changing its bootable setting" };
      default: return { ok: false, reason: undefined };
    }
  };

  const openAct = (key: VolumeActionKey) => {
    if (key === "clone") {
      // Deep-link to the create screen with THIS volume preselected as the
      // clone source. The create screen's clone picker (useVolumeClonePicker)
      // resolves `?clone=` against its live labels — "name · NN GiB" — so the
      // value built here must match that exact format, not a raw id/uuid
      // (see useVolumeClonePicker in use-volume-pickers.ts).
      const cloneName = view.name?.trim() || view.id;
      const cloneLabel = `${cloneName} · ${view.size} GiB`;
      router.push(`/volumes/new?clone=${encodeURIComponent(cloneLabel)}`);
      return;
    }
    const cfg = dialogConfig(key, facts, dialogLive);
    if (cfg) setDialog(cfg);
  };

  // Action-bar convention (DetailHeader): at most two visible buttons. The
  // visible set is Attach/Detach + Snapshot; Extend and every other action
  // (Edit, retype/bootable, transfer, admin) live in the "More" dropdown;
  // Delete is last, divider-separated, destructive.
  const actBtn = (label: string, icon: React.ReactNode, key: GateKey, variant: "primary" | "outline" | "danger" = "outline") => {
    const g = gate(key);
    const disabled = blocked || !g.ok;
    const title = blocked ? undefined : g.ok ? undefined : g.reason;
    return (
      <ReasonTooltip reason={title}>
        <Button
          variant={variant}
          size="sm"
          aria-disabled={disabled || undefined}
          iconLeft={icon}
          className={disabled ? cn("cursor-not-allowed opacity-50", variant === "danger" ? "hover:bg-[var(--color-danger)]" : "hover:bg-transparent") : undefined}
          onClick={(e) => { if (disabled) { e.preventDefault(); return; } openAct(key); }}
        >
          {label}
        </Button>
      </ReasonTooltip>
    );
  };

  // Extend lives in More as the FIRST menu entry, since buildVolumeMenu's own
  // "Capacity & Type" group would otherwise bury it alongside
  // retype/bootable. Snapshot/Attach/Detach stay
  // excluded from the shared menu (they're visible-bar-only); Delete is left
  // IN — buildVolumeMenu appends it last, divider-separated, destructive.
  const extendGate = gate("extend");
  const extendDisabled = blocked || !extendGate.ok;
  const extendMenuItem: DropdownItemSpec = {
    label: "Extend",
    icon: <VolumeGlyph icon="extend" size={16} />,
    disabled: extendDisabled,
    onClick: extendDisabled ? undefined : () => openAct("extend"),
  };
  // Delete is EXCLUDED from `buildVolumeMenu` here (it only knows the
  // transient-state gate) and appended manually below with ownership ANDed
  // in. An ownership-locked row is shown plain-disabled with its reason in
  // the `hint` (LOCK_REASON_SHORT) — no lock glyph.
  const ownership = volumeDeleteGate({ ownerProjectId: view.ownerProjectId }, session);
  const deleteFactsOk = eligible("delete", facts);
  const deleteOk = deleteFactsOk && ownership.editable;
  const deleteDisabled = blocked || !deleteOk;
  const deleteMenuItem: DropdownItemSpec = {
    label: "Delete",
    icon: <VolumeGlyph icon="trash" size={16} />,
    danger: true,
    disabled: deleteDisabled,
    hint: !ownership.editable
      ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"]
      : !deleteFactsOk
        ? menuReason("delete", facts)
        : undefined,
    onClick: deleteDisabled ? undefined : () => openAct("delete"),
  };
  // There is no "Add metadata" item here: KeyValueSection carries its own "+"
  // row at the end of the list, populated or empty.
  const moreItems: DropdownItemSpec[] = [
    extendMenuItem,
    ...buildVolumeMenu({
      v: facts,
      admin,
      blocked,
      open: openAct,
      exclude: { snapshot: true, extend: true, attach: true, detach: true, delete: true },
    }),
    { divider: true },
    deleteMenuItem,
  ];

  /* ---- per-section read state ---- */
  // A primary-read failure never reaches a section: it early-returns the shared
  // full-page error below. So a section's state is only ever its OWN sub-read's.
  const secState = (id: string): SectionReadState => sectionStates?.[id] ?? "ready";
  // SectionState.onRetry is required; onRetry is only optional at the props
  // boundary because the loading/not-found/error page states never render a
  // section. A no-op fallback keeps the type honest without changing behavior.
  const doRetry = onRetry ?? (() => {});

  /* ---- overview ---- */
  // Overview is populated by the primary volume read, so it never has its own
  // async loading or error slot — a failed primary read early-returns the shared
  // full-page error below, and this section is not rendered at all.
  const editGate = gate("edit");
  const bootableGate = gate("bootable");
  const overview = (
    <SectionState state={pageState === "error" ? "error" : "ready"} label="overview" onRetry={doRetry}>
      <div className={styles.overviewGrid}>
        {/* Every value renders through the ValueCell family: one rendering per
            API data type, identical on all detail pages. An absent value is
            <MissDash /> automatically. */}
        <DetailField label="Attached to">
          {attached ? (
            <span className="inline-flex flex-wrap items-center gap-[var(--space-2)]">
              <AsyncInstanceName id={view.attachments[0].serverId} name={view.attachments[0].serverName} asValue />
              <ValueMono value={view.attachments[0].device} />
            </span>
          ) : (
            <MissDash />
          )}
        </DetailField>
        {/* Source sits right after Attached to, before Size/Volume Type. */}
        <DetailField label="Source">
          {view.bootable && view.sourceImage ? (
            <ValueLink
              href={view.sourceImage.href}
              value={view.sourceImage.name}
              title={`Open image ${view.sourceImage.name}`}
            />
          ) : (
            <ValueText value={view.source} />
          )}
        </DetailField>
        {/* Cinder reports GiB — binary math with binary labels, via the one
            `formatSize()`, not a `${size} GiB` template. */}
        <DetailField label="Size"><ValueCell type="size" value={view.size} from="GiB" /></DetailField>
        <DetailField label="Volume Type"><ValueMono value={view.voltype} /></DetailField>
        {/* Static creation-time attributes → plain Enabled/Disabled, never a chip. */}
        <DetailField label="Encrypted"><ValueBoolean value={view.encrypted} /></DetailField>
        {/* Bootable is editable post-create, so it carries the OverviewGrid
            edit pencil — not an inline checkbox: every neighbour here
            (Encrypted, Size, Type) is read-only state text, and a checkbox
            would render dead on the common in-use volume, where `bootable`
            can't toggle. The pencil stays present-but-disabled with the
            gate's reason rather than vanishing. */}
        <DetailField
          label="Bootable"
          editLabel="bootable"
          blocked={blocked}
          editDisabled={!bootableGate.ok}
          editTitle={bootableGate.ok ? undefined : bootableGate.reason}
          onEdit={() => openAct("bootable")}
        >
          <ValueBoolean value={view.bootable} />
        </DetailField>
        <DetailField label="Created"><ValueDateTime value={view.created} /></DetailField>
        <DetailField label="Updated"><ValueDateTime value={view.updated} /></DetailField>
        <DetailField label="Availability Zone">
          <ValueAZ zones={view.az} />
        </DetailField>
        {/* The owning project appears on every detail page, admin-only,
            last in the shared block. Cinder
            carries only the id, same as every other resource's Project field
            — never a fabricated name. */}
        {admin ? (
          <DetailField label="Project">
            <ValueCell type="project" value={view.ownerProjectId} />
          </DetailField>
        ) : null}
        <DetailField
          label="Description"
          editLabel="description"
          blocked={blocked}
          editDisabled={!editGate.ok}
          editTitle={editGate.ok ? undefined : editGate.reason}
          onEdit={() => openAct("edit")}
        >
          <ValueText value={view.description} />
        </DetailField>
      </div>
    </SectionState>
  );

  /* ---- attachments ---- */
  const attachColumns: SubColumn<VolumeDetailView["attachments"][number]>[] = [
    { key: "instance", header: "Instance", preset: "primaryName", cell: (r) => <AsyncInstanceName id={r.serverId} name={r.serverName} /> },
    { key: "device", header: "Device", font: "mono", preset: "text", cell: (r) => r.device },
    { key: "attachedAt", header: "Attached at", font: "body", preset: "date", cell: (r) => r.attachedAt },
    ...(admin
      ? [{ key: "host", header: "Host", font: "mono" as const, preset: "text" as const, cell: (r: VolumeDetailView["attachments"][number]) => r.host }]
      : []),
  ];
  const attachments = (
    <SectionState state={secState("attachments")} label="attachments" onRetry={doRetry} columns={attachColumns} actionCount={1}>
      <SubResourceTable
        tableId="volumes:attachments"
        actionCount={1}
        rows={view.attachments}
        columns={attachColumns}
        empty="This volume isn’t attached. An instance can’t use it until you attach it."
        emptyAction={
          attached ? undefined : (
            <ReasonTooltip reason={gate("attach").ok ? "Attach to an instance." : gate("attach").reason}>
              <Button variant="outline" size="sm" disabled={blocked || !gate("attach").ok} iconLeft={<Glyph name="plug" size={14} strokeWidth={1.7} />} onClick={() => openAct("attach")}>
                Attach to instance
              </Button>
            </ReasonTooltip>
          )
        }
        rowActions={(r) => (
          <IconButton size="sm" variant="ghost" disabled={blocked} label={`Detach from ${r.serverName}`} tone="danger" onClick={() => openAct("detach")}>
            <Glyph name="unplug" size={16} strokeWidth={1.8} />
          </IconButton>
        )}
      />
    </SectionState>
  );

  /* ---- snapshots ---- */
  const snapColumns: SubColumn<VolumeDetailView["snapshots"][number]>[] = [
    // The snapshot's own surface is a dialog, not a route — there is no
    // per-id volume-snapshot page — so the name opens the SAME View dialog
    // the /volume-snapshots list opens, rather than reading as inert text
    // beside a row whose every other cell is live.
    {
      key: "name",
      header: "Snapshot",
      font: "strong",
      preset: "primaryName",
      cell: (r) => <ValueLinkButton value={r.name} onClick={() => setViewSnapshot(r)} />,
    },
    { key: "status", header: "Status", preset: "status", cell: (r) => <SnapshotStatusCell status={r.status} progress={r.progress} /> },
    { key: "size", header: "Size", font: "mono", preset: "numeric", cell: (r) => `${r.size} GiB` },
    { key: "created", header: "Created", font: "body", preset: "date", cell: (r) => <ValueDateTime value={r.createdAt} /> },
  ];
  const snapshots = (
    <SectionState state={secState("snapshots")} label="snapshots" onRetry={retry?.snapshots ?? doRetry} columns={snapColumns} actionCount={1}>
      <SubResourceTable
        tableId="volumes:snapshots"
        actionCount={1}
        rows={view.snapshots}
        columns={snapColumns}
        empty="No snapshots yet. Create one from the action bar."
        emptyAction={
          <Button variant="outline" size="sm" disabled={blocked || !gate("snapshot").ok} iconLeft={<VolumeGlyph icon="snapshot" size={14} />} onClick={() => openAct("snapshot")}>
            Create snapshot
          </Button>
        }
        rowActions={(r) => (
          <IconButton size="sm" variant="ghost" disabled={blocked} label={`Delete snapshot ${r.name}`} tone="danger" onClick={() => setDelSnapshot({ id: r.id, name: r.name })}>
            <Glyph name="trash" size={16} strokeWidth={1.8} />
          </IconButton>
        )}
      />
    </SectionState>
  );

  /* ---- backups ---- */
  const backupColumns: SubColumn<VolumeDetailView["backups"][number]>[] = [
    { key: "name", header: "Backup", font: "strong", preset: "primaryName", cell: (r) => r.name },
    { key: "kind", header: "Type", preset: "boolean", cell: (r) => <IncrementalCell incremental={String(r.kind).toLowerCase() === "incremental"} size="sm" /> },
    { key: "status", header: "Status", preset: "status", cell: (r) => <BackupStatusCell status={r.status} failReason={r.failReason} /> },
    { key: "size", header: "Size", font: "mono", preset: "numeric", cell: (r) => `${r.size} GiB` },
    { key: "created", header: "Created", font: "body", preset: "date", cell: (r) => r.created },
  ];
  const backups = (
    <SectionState state={secState("backups")} label="backups" onRetry={retry?.backups ?? doRetry} columns={backupColumns} actionCount={1}>
      <SubResourceTable
        tableId="volumes:backups"
        actionCount={1}
        rows={view.backups}
        columns={backupColumns}
        empty="No backups yet for this volume."
        rowActions={(r) => (
          <IconButton size="sm" variant="ghost" disabled={blocked} label={`Delete backup ${r.name}`} tone="danger" onClick={() => setDelBackup({ id: r.id, name: r.name })}>
            <Glyph name="trash" size={16} strokeWidth={1.8} />
          </IconButton>
        )}
      />
    </SectionState>
  );

  /* ---- encryption (encrypted only) — read-only KeyValueSection ---- */
  // No canEdit/canAdd/canRemove and no gate: a read-only section reserves no
  // action track at all (see the Metadata section just below for the
  // error-only SectionState/loading split).
  const encRows: VolumeMetaPair[] = view.encryption ?? STATIC_ENCRYPTION;
  const encryption = (
    <SectionState state={secState("encryption") === "error" ? "error" : "ready"} label="encryption" onRetry={retry?.encryption ?? doRetry}>
      <KeyValueSection
        rows={encRows}
        noun="encryption setting"
        emptyText="No encryption metadata."
        note="Read-only — per-volume LUKS encryption, defined by the volume type."
        loading={secState("encryption") === "loading"}
      />
    </SectionState>
  );

  /* ---- metadata (in-row inline) ---- */
  // The shared KeyValueSection edits in the row and carries a single "+" at the
  // end of the list. `columns`/`actionCount` stay off SectionState — the KV
  // section owns its own skeleton geometry (a table-shaped skeleton over a
  // list would draw the wrong loading shape).
  const metadata = (
    <SectionState state={secState("metadata") === "error" ? "error" : "ready"} label="metadata" onRetry={doRetry}>
      <KeyValueSection
        rows={view.metadata}
        noun="metadata"
        addLabel="Add metadata"
        emptyText="No metadata added yet."
        canEdit
        canAdd
        canRemove
        loading={secState("metadata") === "loading"}
        gate={blocked ? { ok: false } : { ok: true }}
        onSaveValue={(key, value) => onEditMetadata?.(key, value) ?? Promise.resolve()}
        onAddPair={(key, value) => onAddMetadata?.(key, value) ?? Promise.resolve()}
        onRemove={(row) => setMetaDialog({ kind: "remove", key: row.key, value: row.value })}
      />
    </SectionState>
  );

  /* ---- pending transfer (only while awaiting-transfer) ---- */
  // A distinct read (useVolumeTransfer) drives THIS section's state — a
  // list-read failure shows the friendly retry slot (SectionState), never a raw
  // service+code (CONTRIBUTING.md, "Required states"). The Cancel transfer MUTATION error is what
  // surfaces verbatim, via the tracked toast the ConfirmDialog delegates to.
  const awaitingTransfer = status === "awaiting-transfer";
  const pendingTransfer = (
    <SectionState state={transferState ?? "ready"} label="pending transfer" onRetry={onRetryTransfer ?? doRetry}>
      {transfer ? (
        <div className="flex flex-col">
          <SpecRow k="Transfer name" v={transfer.name?.trim() || "—"} first />
          <SpecNodeRow k="Transfer ID">
            <CopyId value={transfer.id} label="Copy transfer ID" />
          </SpecNodeRow>
          <SpecRow k="Created" v={formatDateTime(transfer.created_at)} />
          <div className="mt-[var(--space-4)]">
            <Button
              variant="outline"
              size="sm"
              disabled={blocked}
              iconLeft={<VolumeGlyph icon="cancelTransfer" size={15} />}
              onClick={() => setCancelTransferOpen(true)}
            >
              Cancel transfer
            </Button>
          </div>
        </div>
      ) : (
        <div className={subTableStyles.emptyRow}>No pending transfer.</div>
      )}
    </SectionState>
  );

  // Accordion meta-count is suppressed until the owning section is "ready" (via
  // the shared `readyMeta` gate) so a loading/errored section never shows a
  // stale or zero count. Attachments/metadata ride the primary read → always
  // "ready", so they still show their count — but they route through the same
  // gate as snapshots/backups, so the page can't half-suppress.
  const sections: DetailSection[] = [
    // The accordion meta slot carries NOTHING beside a section title. The
    // per-section counts below are a different system (the `readyMeta` gate).
    { id: "overview", label: "Overview", icon: <Glyph name="grid" size={18} strokeWidth={1.6} />, meta: "", body: overview },
    { id: "attachments", label: "Attachments", icon: <Glyph name="plug" size={18} strokeWidth={1.6} />, meta: readyMeta(secState("attachments"), view.attachments.length), body: attachments },
    { id: "snapshots", label: "Snapshots", icon: <VolumeGlyph icon="snapshot" size={18} strokeWidth={1.6} />, meta: readyMeta(secState("snapshots"), view.snapshots.length), body: snapshots },
    { id: "backups", label: "Backups", icon: <VolumeGlyph icon="backup" size={18} strokeWidth={1.6} />, meta: readyMeta(secState("backups"), view.backups.length), body: backups },
  ];
  if (view.encrypted) sections.push({ id: "encryption", label: "Encryption", icon: <Glyph name="lock" size={18} strokeWidth={1.6} />, meta: "LUKS", body: encryption });
  sections.push({ id: "metadata", label: "Metadata", icon: <Glyph name="tag" size={18} strokeWidth={1.6} />, meta: readyMeta(secState("metadata"), view.metadata.length), body: metadata });
  // While a transfer is pending, insert the Pending transfer
  // section right after Overview.
  if (awaitingTransfer) {
    sections.splice(1, 0, { id: "transfer", label: "Pending Transfer", icon: <VolumeGlyph icon="transfer" size={18} strokeWidth={1.6} />, meta: "pending", body: pendingTransfer });
  }

  // The metadata Remove confirm is the only metadata dialog.
  const metaRemove = metaDialog;

  const faultPanel = error ? (
    <div className={styles.fault}>
      <div className={styles.faultHead}>
        <span className={styles.faultIcon}><Glyph name="alertState" size={19} strokeWidth={1.8} /></span>
        <span className={styles.faultTitle}>Volume error</span>
        <span className={styles.faultCode}>{status}</span>
      </div>
      <div className={styles.faultMsg}>
        The last operation failed and Cinder left this volume in {volumeStatusLabel(status)}. An admin can Reset status to clear the stuck state, or Force delete the volume.
      </div>
    </div>
  ) : null;

  const backButton = (
    <DetailBackLink label="Back to Volumes" onClick={onBack} />
  );

  if (pageState === "loading") {
    // Section cards draw 3 lines (full/wide/narrow), so withNarrowLine stays at
    // its default.
    return <div className={styles.container}>{backButton}<DetailSkeleton specRows={8} sections={3} /></div>;
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailNotFound
          title="Volume not found"
          body="No volume with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel="Back to Volumes"
          onBack={onBack}
        />
      </div>
    );
  }
  if (pageState === "error") {
    // PRIMARY read failed — render a full-page error, never the fabricated
    // identity chrome (empty name, default status chip, enabled Detach/Delete)
    // over a volume that was never returned. No volume object exists, so there
    // is nothing to act on.
    return (
      <div className={styles.container}>
        {backButton}
        <DetailLoadError
          title="Couldn’t load this volume"
          body="The volume service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Volumes"
          onRetry={doRetry}
          onBack={onBack}
        />
      </div>
    );
  }

  return (
    <div className={styles.container}>
      {backButton}

      <DetailHeader
        icon={<Glyph name="vol" size={26} strokeWidth={1.6} />}
        title={view.name}
        statusKind={statusKindOf(status)}
        statusLabel={volumeStatusLabel(status)}
        id={view.id}
        idNoun="volume"
        actions={
          <div className={styles.actionBar}>
            <div className={styles.actionRow}>
              <div className={styles.primaryCluster}>
                {/* Neither slot is primary: every action-cluster button renders
                    outline (or danger). */}
                {attached
                  ? actBtn("Detach", <Glyph name="unplug" size={16} strokeWidth={1.7} />, "detach")
                  : actBtn("Attach", <Glyph name="plug" size={16} strokeWidth={1.7} />, "attach")}
                {actBtn("Snapshot", <VolumeGlyph icon="snapshot" size={16} />, "snapshot")}
              </div>
              <Dropdown
                align="right"
                width={252}
                items={moreItems}
                trigger={
                  <Button variant="outline" size="sm" iconLeft={<Glyph name="more" size={18} strokeWidth={1.9} />} iconRight={<Glyph name="chevronDown" size={14} strokeWidth={1.8} />} title={blocked ? undefined : "More actions"}>
                    More
                  </Button>
                }
              />
            </div>
          </div>
        }
      />

      {faultPanel}

      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      <VolumeActionDialog
        config={dialog}
        onClose={() => setDialog(null)}
        onSubmit={
          onAction
            ? (key, vals) =>
                onAction({ key, volumeId: view.id, facts, values: vals })
            : undefined
        }
      />

      {/* Cancel transfer: a plain (non-destructive, primary)
          ConfirmDialog. It delegates its lifecycle to the tracked toast, so a
          DELETE fault (404 already-accepted / 403 policy) surfaces verbatim
          there; the volume's transition poll then settles the section away. */}
      <ConfirmDialog
        open={cancelTransferOpen}
        onOpenChange={setCancelTransferOpen}
        tone="neutral"
        verb={VERBS.cancel}
        resourceType="volume-transfers"
        targets={transfer ? [{ id: transfer.id, name: transfer.name?.trim() || view.name }] : []}
        consequence={`The volume ${view.name} returns to Available and stays in this project.`}
        onConfirm={() =>
          transfer &&
          onAction?.({
            key: "cancel-transfer",
            volumeId: view.id,
            facts,
            values: { transferId: transfer.id },
          })
        }
      />

      {/* The snapshot's read-only surface, opened from its name — the SAME
          dialog the /volume-snapshots list opens, so one snapshot never reads
          two ways. Create volume hands off exactly as it does there: View
          closes, the create dialog opens on the snapshot it named. */}
      <ViewSnapshotDialog
        open={viewSnapshot != null}
        onClose={() => setViewSnapshot(null)}
        snapshot={viewSnapshot}
        onCreateVolume={(snap) => {
          setViewSnapshot(null);
          setCreateFromSnapshot(snap as VolumeDetailView["snapshots"][number]);
        }}
      />
      <CreateVolumeFromSnapshotDialog
        open={createFromSnapshot != null}
        onClose={() => setCreateFromSnapshot(null)}
        snapshot={createFromSnapshot}
        onCreate={onCreateVolumeFromSnapshot}
      />

      {/* Row trash → a DELETE confirm (never the create dialog above). This
          snapshot/backup is shown NESTED inside its own volume's detail page,
          a sub-resource slot: the confirm reads sentence case here ("Delete
          snapshot" / "Delete backup"), even though the SAME resource is Title
          Case from its own top-level list ("Delete Snapshot" from
          /volume-snapshots). See the SUB_TYPE_LABELS comment in copy.ts. */}
      <ConfirmDialog
        open={delSnapshot != null}
        onOpenChange={(o) => { if (!o) setDelSnapshot(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="volume-snapshot"
        targets={delSnapshot ? [delSnapshot] : []}
        consequence="Deleting a snapshot doesn’t affect its source volume or any volumes already created from it. This action cannot be undone."
        onConfirm={() => delSnapshot && onDeleteSnapshot?.([delSnapshot])}
      />
      <ConfirmDialog
        open={delBackup != null}
        onOpenChange={(o) => { if (!o) setDelBackup(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="volume-backup"
        targets={delBackup ? [delBackup] : []}
        consequence="Deleting a backup doesn’t affect its source volume or any volume already restored from it. This action cannot be undone."
        onConfirm={() => delBackup && onDeleteBackup?.([delBackup])}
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
            ? `Removes the metadata pair ${metaRemove.key} = ${metaRemove.value} from this volume.`
            : undefined
        }
        onConfirm={() => metaRemove && onRemoveMetadata?.(metaRemove.key)}
      />
    </div>
  );
}

/* --------------------------------- wrapper -------------------------------- */

export function VolumesDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const search = useSearchParams();
  const id = params.id ?? "";

  const { session, resolved } = useAuthenticatedSession();


  // Detail read (Cinder + Nova name-join). Hooks must run every render — they no-op
  // until a session/project resolves (enabled gate inside the hook).
  const { view, pageState, sectionStates, refetch, retry } = useVolumeDetail(id);
  // The pending transfer is a SEPARATE read, gated on the volume
  // being `awaiting-transfer` (it no-ops otherwise). Its own loading/error/retry
  // drives the Pending transfer section — independent of the detail read's
  // per-section `sectionStates` map.
  const { transfer, state: transferState, refetch: refetchTransfer } = useVolumeTransfer(
    id,
    view?.status ?? "",
  );
  // Once Cinder confirms a delete (poll → 404, tracked-mutation
  // success), navigate off this page rather than stranding the operator on a
  // dead /volumes/{id} ("Volume not found"). The list + sidebar/Overview count
  // are invalidated inside the tracked mutation itself (use-volume-actions.ts).
  const onDeleteSettled = React.useCallback(() => router.push("/volumes"), [router]);
  const onAction = useVolumeActionRouter(onDeleteSettled);
  const dialogLive = useActionDialogOptions();

  // Per-row Metadata writes (Add/Edit/Remove) — DIRECT to Cinder, each a tracked
  // toast that invalidates the detail read so the section reflects the change.
  const metaActions = useVolumeMetadataActions(id, view?.name || id);

  // Snapshot/backup row DELETE — the SAME tracked Cinder calls the
  // /volume-snapshots and /backups lists use (one tracked toast, partial
  // success first-class, Cinder 4xx surfaced verbatim). Also refetches this
  // detail read so the section drops the row once Cinder confirms.
  const queryClient = useQueryClient();
  const { removeSnapshots, createVolumeFromSnapshot } = useSnapshotActions();
  const { removeBackups } = useBackupActions();
  const onDeleteSnapshot = React.useCallback(
    (targets: Parameters<typeof removeSnapshots>[0]) => {
      void removeSnapshots(targets).then(() => {
        void queryClient.invalidateQueries({ queryKey: qk.volumeDetail.all });
      });
    },
    [removeSnapshots, queryClient],
  );
  const onDeleteBackup = React.useCallback(
    (targets: Parameters<typeof removeBackups>[0]) => {
      void removeBackups(targets).then(() => {
        void queryClient.invalidateQueries({ queryKey: qk.volumeDetail.all });
      });
    },
    [removeBackups, queryClient],
  );

  if (!resolved || !session) return null;

  // `admin` is a URL toggle (admin mode reveals admin actions + the host
  // column). The page state comes from the live read, not the URL.
  const admin = search.get("admin") === "1";

  return (
    <ConsoleShell session={session} active="volumes">
      <VolumesDetailScreen
        view={view ?? emptyVolumeView(id)}
        toggles={{ blocked: false, admin, pageState, session: deriveEditGateSession(session) }}
        onBack={() => router.push("/volumes")}
        onAction={onAction}
        dialogLive={dialogLive}
        onRetry={refetch}
        retry={retry}
        sectionStates={sectionStates}
        onDeleteSnapshot={onDeleteSnapshot}
        onCreateVolumeFromSnapshot={createVolumeFromSnapshot}
        onDeleteBackup={onDeleteBackup}
        onAddMetadata={metaActions.addMetadata}
        onEditMetadata={metaActions.editMetadata}
        onRemoveMetadata={metaActions.removeMetadata}
        transfer={transfer}
        transferState={transferState}
        onRetryTransfer={refetchTransfer}
      />
    </ConsoleShell>
  );
}

/** Minimal placeholder view so the screen's loading / not-found early-returns can
 *  render before any real volume data is present (the computed sections are not
 *  shown in those states). */
function emptyVolumeView(id: string): VolumeDetailView {
  return {
    id,
    uid: "",
    name: "",
    status: "available",
    size: 0,
    voltype: "",
    bootable: false,
    encrypted: false,
    az: "",
    source: "",
    created: "",
    updated: "",
    description: "",
    attachments: [],
    snapshots: [],
    backups: [],
    backupBase: { hasBase: false },
    metadata: [],
  };
}
