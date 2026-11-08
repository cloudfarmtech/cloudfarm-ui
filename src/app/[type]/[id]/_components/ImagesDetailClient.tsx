"use client";

/**
 * ImagesDetailClient.tsx — Glance v2 image detail screen.
 *
 * Talks to Glance directly: the PRIMARY read (use-image-detail → GET
 * /v2/images/{id}) drives the page state; every mutation runs through
 * use-image-detail-actions (JSON-Patch edit / property add·replace·remove,
 * protect, deactivate, download, delete) as a tracked toast. A light delta on the
 * security-groups / networks detail family: identity header (editable name ·
 * copyable full UUID · status chip reusing the LIST taxonomy) + a state-gated
 * action bar + an Accordion of sub-sections.
 *
 * SECTIONS: Overview (summary attribute grid) · Properties (os_ / hw_ k/v,
 * add/replace/remove — these ride ON the image object, so they share the primary
 * read's state) · Deactivation (admin-only). Image members are not shown here.
 *
 * EDIT is JSON-Patch; disk_format / container_format are IMMUTABLE post-data and
 * stay READ-ONLY everywhere (shown read-only in the Edit dialog, never editable).
 * Delete on a protected image opens the unprotect-first blocker, never a bare 403.
 *
 * ADMIN is inferred from the active-project role names (auth.isAdminRoles); it
 * reveals the admin-only Public visibility option and the Deactivation section.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { isAdminRoles } from "@/lib/auth";
import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useImageDetail, emptyImageView } from "@/hooks/use-image-detail";
import { useImageDetailActions } from "@/hooks/use-image-detail-actions";
import { GLANCE_TAG_MAX } from "@/lib/openstack/glance";
import { maxLengthError, numberRangeError } from "@/lib/validation/field-rules";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusIndicator } from "@/components/patterns/status-indicator";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { ValueCell } from "@/components/patterns/ValueCell";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { FormDialog } from "@/components/patterns/FormDialog";
import { ViewDialog } from "@/components/patterns/ViewDialog";
import { ImageIcon, Glyph, ImgGlyph } from "@/components/icons";
import { cn } from "@/lib/utils";
import {
  imageStatusKind,
  imageStatusLabel,
  type ImageVisibility,
} from "@/app/[type]/_components/image-config";
import { VIS_LABEL, VIS_TITLE } from "@/app/[type]/_components/image-cells";
import { KeyValueSection } from "@/components/patterns/KeyValueSection";
import { SectionState } from "@/components/patterns/SectionState";
import { readyMeta } from "@/lib/async-state";
import { imageEditGate } from "@/app/[type]/_components/_lib/image-edit-gate";
import type { EditGateSession } from "@/lib/resource-edit-gate";
import { LOCK_REASON, LOCK_REASON_SHORT, VERBS } from "@/lib/notifications/copy";

import { DetailField } from "./detail-field";
import { EditTagsDialog } from "./EditTagsDialog";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections } from "./detail-chrome";
import {
  type ImageDetailView,
  type ImageProperty,
  type PageState,
  // Local per-section read-state union — aliased to avoid colliding with the
  // pattern's `SectionState` component (same name, different thing).
  type SectionState as SectionReadState,
  type ImageActionGate,
  type ImageActionKey,
  imageSaveCommand,
  imageActionGate,
} from "./images-detail-view";

type ImageDetailActions = ReturnType<typeof useImageDetailActions>;
import styles from "../resource-detail.module.css";
import img from "./images-detail.module.css";

/**
 * disk_format / container_format are immutable once image data exists — the
 * authored tooltip says so. It rides a wrapper only when there IS a value: an
 * absent format renders `MissDash`, which carries its own "No value" title, and
 * two competing native tooltips on one value is a defect.
 */
function ImmutableFormat({ value }: { value: string }) {
  if (!value) return <ValueCell type="mono" value={value} />;
  return (
    <span title="Immutable once image data exists">
      <ValueCell type="mono" value={value} />
    </span>
  );
}

/* =============================== dialogs ================================== */

type OpenDialog =
  | { kind: "edit" }
  | { kind: "tags" }
  | { kind: "delete" }
  | { kind: "delprop"; row: ImageProperty }
  | { kind: "blocker" }
  | { kind: "downloadcli" }
  | null;

/**
 * Glance's rule for one image tag, handed to the shared Edit-tags dialog in
 * place of its Nova default.
 *
 * The image schema publishes `tags.items = { type: "string", maxLength: 255 }`
 * and nothing else — no character class — so length is the whole rule. Nova's
 * default additionally rejects `,` and `/` and caps at 60, all of which Glance
 * accepts; applying it here would refuse valid tags.
 */
const glanceTagRule = (tag: string) => maxLengthError(tag, GLANCE_TAG_MAX, "Tag");

/* ----------------------- create-replacement deep-link --------------------- */
// Glance has no in-place re-import for a killed record. The killed-state action
// deep-links into Create image pre-seeded with the failed image's recoverable
// fields; the create screen parses these back out (image-seed-params).
function buildReplacementHref(view: ImageDetailView): string {
  const params = new URLSearchParams();
  params.set("seed_name", view.name);
  params.set("disk_format", view.diskFormat);
  params.set("container_format", view.containerFormat);
  // Only seed a real source URL — never fabricate one.
  if (view.sourceUrl && view.sourceUrl.trim()) params.set("source_url", view.sourceUrl.trim());
  return `/images/new?${params.toString()}`;
}

// Min disk and Min RAM validate through `numberRangeError` rather than the
// `min={0}` attribute alone: with the attribute only, a negative value would leave
// Save enabled and the browser's own constraint bubble would be the only
// feedback, a native tooltip in a form that states every other rule in its own
// error style. Glance's schema types both as a non-negative integer and
// publishes no ceiling, so none is invented (`numberRangeError`'s standing rule).
//
// Module scope: the bounds are constant, so the object keeps one identity across
// renders.
const NUM = { min: 0, integer: true } as const;

/* ================================ screen ================================== */

function ImagesDetailScreen({ view, admin, gateSession, pageState, faultDetail, sectionState, actions, onCreateReplacement, onRetry, onBack }: {
  view: ImageDetailView;
  admin: boolean;
  gateSession: EditGateSession;
  pageState: PageState;
  faultDetail?: string;
  sectionState: (id: "properties") => SectionReadState;
  actions: ImageDetailActions;
  onCreateReplacement: (href: string) => void;
  onRetry: () => void;
  onBack: () => void;
}) {
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  const [openSections, setOpenSections] = React.useState<string[]>(["overview"]);

  // Edit dialog working values.
  const [edit, setEdit] = React.useState({ name: "", visibility: "private" as ImageVisibility, minDisk: "0", minRam: "0", protected: false });

  const status = view.status;
  const isKilled = status === "killed";
  const isProtected = view.protected;

  const backButton = (
    <DetailBackLink label="Back to Images" onClick={onBack} />
  );

  /* ----------------------------- page states ----------------------------- */
  if (pageState === "loading") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailSkeleton specRows={9} sections={2} />
      </div>
    );
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailNotFound
          title="Image not found"
          body="No image with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel="Back to Images"
          onBack={onBack}
        />
      </div>
    );
  }
  if (pageState === "error") {
    // PRIMARY read failed — render the shared full-page error, never the
    // fabricated identity chrome (blank name, default status chip, enabled
    // destructive actions). No image object exists, so there is nothing to act
    // on. `detail` carries the curated, leak-free fault sentence (the hook's
    // `curateImageFault`), falling back to the calm default line.
    return (
      <div className={styles.container}>
        {backButton}
        <DetailLoadError
          title="Couldn’t load this image"
          body="The image service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Images"
          detail={faultDetail?.trim() ? faultDetail : "The image service is unavailable."}
          onRetry={onRetry}
          onBack={onBack}
        />
      </div>
    );
  }

  /* --------------------------- action eligibility ------------------------ */
  // No real image loaded: every state-changing action must be gated off. (A
  // primary-read failure returns the full-page error above, so the only
  // remaining no-object case is an empty view.)
  const noObject = view.name === "" || view.status === "";
  type Gate = ImageActionGate;
  const ownership = imageEditGate({ owner: view.owner.id || undefined, visibility: view.visibility }, gateSession);
  // Pure eligibility rules live in `imageActionGate` (unit-tested); the screen
  // only feeds it the loaded facts.
  const gate = (key: ImageActionKey): Gate =>
    imageActionGate(key, {
      status,
      noObject,
      ownershipEditable: ownership.editable,
      ownershipLockReason: ownership.lockReason,
      size: view.size,
    });
  const editG = gate("edit");
  const downloadG = gate("download");
  const protectG = gate("protect");
  const deleteG = gate("delete");

  // Protect/Unprotect and Delete live as `DropdownMenuItem`s inside the "More"
  // menu, not plain `<Button>`s — a disabled menu item can't reliably fire
  // hover/focus, so an ownership-locked item carries its reason as short
  // trailing text (LOCK_REASON_SHORT); the icon stays the action's own glyph. A
  // transient-state lock keeps a `ReasonTooltip`.
  const menuItemLabel = (g: Gate, label: string): React.ReactNode =>
    g.ownershipLocked ? (
      label
    ) : (
      <ReasonTooltip reason={!g.ok ? g.reason : undefined}>
        <span>{label}</span>
      </ReasonTooltip>
    );
  /** The ownership half of the split above: the reason rides `DropdownMenuItem`'s
   *  own `hint` slot. The transient-state half keeps its `ReasonTooltip`, which is
   *  a different placement decision, not an oversight. */
  const menuItemHint = (g: Gate): React.ReactNode =>
    g.ownershipLocked ? LOCK_REASON_SHORT[g.lockReason ?? "not-owned"] : undefined;

  const minDiskError = numberRangeError(edit.minDisk, NUM, "Min disk") ?? null;
  const minRamError = numberRangeError(edit.minRam, NUM, "Min RAM") ?? null;

  const onDelete = () => setDialog({ kind: isProtected ? "blocker" : "delete" });
  const openEdit = () => {
    setEdit({ name: view.name, visibility: view.visibility, minDisk: String(view.minDisk), minRam: String(view.minRam), protected: view.protected });
    setDialog({ kind: "edit" });
  };
  // The shared EditTagsDialog seeds itself from `tags` every time it opens.
  const openTags = () => setDialog({ kind: "tags" });

  /* -------------------------------- header ------------------------------- */
  // Action-bar grouping: two visible, frequent, safe actions — Edit metadata +
  // Download — then a single More dropdown holding the secondary action
  // (Protect/Unprotect) with Delete last, divider-separated, destructive. Both
  // visible buttons are explicitly `outline`: neither is the page's primary act,
  // so the first visible button must not fall back to the primary variant.
  const actionBar = (
    <div className={styles.actionRow}>
      <span className="inline-flex items-center gap-[var(--space-2)]">
        <ReasonTooltip reason={editG.ownershipLocked ? undefined : editG.ok ? undefined : editG.reason}>
          <Button
            variant="outline"
            size="sm"
            disabled={!editG.ok}
            onClick={openEdit}
            iconLeft={<Glyph name="pencil" size={16} strokeWidth={1.7} />}
          >
            Edit metadata
          </Button>
        </ReasonTooltip>
      </span>
      <ReasonTooltip reason={downloadG.ok ? undefined : downloadG.reason}>
        <Button variant="outline" size="sm" disabled={!downloadG.ok} onClick={() => setDialog({ kind: "downloadcli" })} iconLeft={<ImgGlyph name="download" size={16} strokeWidth={1.7} />}>Download via CLI</Button>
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
        {/* "Add property" does not live here: KeyValueSection carries its own "+"
            row at the end of the list, populated or empty, so the action bar has no
            duplicate. Properties is reached by expanding the section. */}
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={!protectG.ok}
            hint={menuItemHint(protectG)}
            // The detail page's ACTION icon: shieldKeyhole = Protect, shieldOff =
            // Unprotect. fileLock is the Protected STATE marker (the preflight
            // blocker below and the images-LIST row marker).
            icon={<ImgGlyph name={isProtected ? "shieldOff" : "shieldKeyhole"} size={16} strokeWidth={1.7} />}
            onSelect={() => actions.protect(!isProtected)}
          >
            {menuItemLabel(protectG, isProtected ? "Unprotect" : "Protect")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!deleteG.ok}
            hint={menuItemHint(deleteG)}
            danger
            icon={<Glyph name="trash" size={16} strokeWidth={1.7} />}
            onSelect={onDelete}
          >
            {menuItemLabel(deleteG, "Delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  const header = (
    <DetailHeader
      icon={<ImageIcon size={26} strokeWidth={1.6} />}
      title={view.name || "Couldn’t load image"}
      // No Visibility badge beside the status chip: it would duplicate the
      // Overview-grid value and dilute the header, where the status chip is the
      // only thing that should read as a state. Visibility is plain text in
      // Overview only.
      statusKind={imageStatusKind(status)}
      statusLabel={imageStatusLabel(status)}
      id={view.id}
      idNoun="image"
      actions={actionBar}
    />
  );

  /* ------------------------------ fault panel ---------------------------- */
  const faultPanel = isKilled ? (
    <div className={styles.fault}>
      <div className={styles.faultHead}>
        <span className={styles.faultIcon}><Glyph name="alertState" size={19} strokeWidth={1.8} /></span>
        <span className={styles.faultTitle}>Import failed</span>
      </div>
      <div className={styles.faultMsg}>
        Glance reported this image as <span className={img.faultStatus}>killed</span> and the data never landed. Reason: <span className={img.faultReason}>{view.failReason ?? "import failed"}</span>
      </div>
      <div className={img.faultActions}>
        <Button
          variant="outline"
          title="A failed record can&rsquo;t be re-imported. This opens Create image pre-filled with the name, formats and source URL so a fresh import runs. Delete this one after."
          iconLeft={<Glyph name="plus" size={14} strokeWidth={1.7} />}
          onClick={() => onCreateReplacement(buildReplacementHref(view))}
        >Create replacement image</Button>
        <span className="inline-flex items-center gap-[var(--space-2)]">
          <ReasonTooltip reason={deleteG.ownershipLocked ? undefined : deleteG.ok ? undefined : deleteG.reason}>
            <Button
              variant="danger"
              disabled={!deleteG.ok}
              iconLeft={<Glyph name="trash" size={14} strokeWidth={1.7} />}
              onClick={onDelete}
            >
              Delete image
            </Button>
          </ReasonTooltip>
        </span>
      </div>
    </div>
  ) : null;

  /* ------------------------------- overview ------------------------------ */
  const visEditReason =
    view.visibility === "public" && !admin
      ? "Public visibility is set by an admin."
      : editG.ownershipLocked
        ? LOCK_REASON[editG.lockReason ?? "not-owned"]
        : editG.reason;
  const overview = (
    // pageState's loading/not-found/error branches all return above (this
    // component never reaches here otherwise) — the slot exists so Overview
    // renders in the same error-slot form as every other detail page; state is
    // always "ready".
    <SectionState state="ready" label="overview" onRetry={onRetry}>
      {/* Field order: Checksum, Size, Min Disk/Min RAM, Disk Format, Container
          Format, Visibility, Created, Updated, Protected, Owner (Project,
          admin-gated), Tags. */}
      <div className={styles.overviewGrid}>
        {/* Middle-clipped (head…tail): the same `clip="middle"` ValueMono treatment
            ViewKeyPairDialog's Fingerprint field uses — no new truncation
            component. */}
        <DetailField label="Checksum">
          <ValueCell type="mono" value={view.checksum} copyable copyLabel="Copy checksum" clip="middle" />
        </DetailField>
        {/* Glance reports both sizes in BYTES (`from="B"`). */}
        <DetailField label="Size"><ValueCell type="size" value={view.size} from="B" /></DetailField>
        <DetailField label="Min Disk / Min RAM">
          {/* Glance reports min_disk in GiB and min_ram in MiB. */}
          <ValueCell type="size" value={view.minDisk} from="GiB" />
          {" / "}
          <ValueCell type="size" value={view.minRam} from="MiB" />
        </DetailField>
        <DetailField label="Disk Format"><ImmutableFormat value={view.diskFormat} /></DetailField>
        <DetailField label="Container Format"><ImmutableFormat value={view.containerFormat} /></DetailField>
        {/* Visibility is a translated enum, so it takes the standard value
            typography and keeps its explanatory tooltip — not a badge. The list
            cell keeps the badge, where a tinted pill is scannable in a column. */}
        <DetailField label="Visibility">
          <span title={VIS_TITLE[view.visibility]}>
            <ValueCell value={VIS_LABEL[view.visibility]} />
          </span>
        </DetailField>
        <DetailField label="Created"><ValueCell type="datetime" value={view.created} /></DetailField>
        <DetailField label="Updated"><ValueCell type="datetime" value={view.updated} /></DetailField>
        <DetailField label="Protected"><ValueCell type="boolean" value={view.protected} /></DetailField>
        {/* The owning-project field is admin-only and WITHHELD entirely from a
            non-admin, as on networks-detail: a non-admin never sees the row, not a
            degraded value inside it. */}
        {admin ? (
          <DetailField label="Project">
            {/* Glance carries only the owner project id; a name is surfaced solely
                when it is genuinely a different string (never fabricated). */}
            <ValueCell
              type="project"
              name={view.owner.name && view.owner.name !== view.owner.id ? view.owner.name : null}
              value={view.owner.id}
            />
          </DetailField>
        ) : null}
        <DetailField label="Tags" editLabel="tags" onEdit={editG.ok ? openTags : undefined} editTitle={editG.ok ? undefined : visEditReason}>
          <ValueCell type="tags" value={view.tags} />
        </DetailField>
      </div>
    </SectionState>
  );

  /* ------------------------------ properties ----------------------------- */
  const propState = sectionState("properties");
  // Add/Edit/Remove all ride the SAME edit gate as the Tags edit affordance —
  // Properties has no independent permission check anywhere in the hook/view
  // layer.
  const propEditReason = editG.ownershipLocked
    ? LOCK_REASON[editG.lockReason ?? "not-owned"]
    : editG.reason;
  const properties = (
    // A loading section short-circuits SectionState to its error-only form and
    // hands `loading` straight to KeyValueSection, which owns its own skeleton
    // geometry (a table-shaped skeleton over a list would draw the wrong loading
    // shape) — no `columns`/`actionCount` off SectionState.
    <SectionState state={propState === "error" ? "error" : "ready"} label="properties" onRetry={onRetry}>
      <KeyValueSection
        rows={view.properties}
        noun="property"
        addLabel="Add property"
        emptyText="No custom properties yet."
        canEdit
        canAdd
        canRemove
        loading={propState === "loading"}
        // Copy is the inline value affordance on canonical-UUID-shaped values
        // only — a kernel or ramdisk ID — never on `ubuntu`, `22.04`, or a
        // hash-valued property (UUID_RE matches UUIDs only, not a hash). The
        // `copy` flag is set per row in the view model (extractImageProperties)
        // rather than blanket-enabled here.
        gate={editG.ok ? { ok: true } : { ok: false, reason: propEditReason }}
        onSaveValue={actions.editProperty}
        onAddPair={actions.addProperty}
        onRemove={(row) => setDialog({ kind: "delprop", row: row as ImageProperty })}
      />
    </SectionState>
  );

  /* ----------------------------- deactivation ---------------------------- */
  const isDeact = status === "deactivated";
  const deactivation = (
    <div className={img.deactRow}>
      <div className={img.deactMain}>
        <div className={img.deactStateRow}>
          <span className={img.deactStateLabel}>Current state</span>
          <StatusIndicator kind={isDeact ? "neutral" : "success"} label={isDeact ? "Deactivated" : "Active"} size="sm" />
        </div>
        <div className={img.deactText}>
          {isDeact
            ? "This image is deactivated: its data is preserved but it can’t be booted or downloaded by non-admin users. Reactivate it to restore normal use."
            : "Deactivating keeps the image data but blocks booting and downloading by non-admin users. Use it to retire an image without deleting it."}
        </div>
      </div>
      <Button variant={isDeact ? "primary" : "outline"} onClick={() => actions.deactivate(!isDeact)} iconLeft={<ImgGlyph name="power" size={15} strokeWidth={1.7} />}>{isDeact ? "Reactivate image" : "Deactivate image"}</Button>
    </div>
  );

  /* ------------------------------- sections ------------------------------ */
  const sections: Array<{ id: string; label: string; icon: React.ReactNode; meta: React.ReactNode; body: React.ReactNode }> = [
    // A section with nothing to count still carries a SUMMARIZING value in the
    // meta slot: the killed state says so outright, otherwise visibility
    // (lowercased, matching the sibling Deactivation meta below) · disk format.
    // The format is omitted rather than trailing a bare separator when Glance
    // has not reported one yet.
    {
      id: "overview",
      label: "Overview",
      icon: <Glyph name="grid" size={18} strokeWidth={1.6} />,
      meta:
        status === "killed"
          ? "killed"
          : [VIS_LABEL[view.visibility].toLowerCase(), view.diskFormat]
              .filter(Boolean)
              .join(" · "),
      body: overview,
    },
    { id: "properties", label: "Properties", icon: <ImgGlyph name="braces" size={18} strokeWidth={1.6} />, meta: readyMeta(propState, view.properties.length), body: properties },
  ];
  if (admin) {
    sections.push({ id: "deactivation", label: "Deactivation", icon: <ImgGlyph name="power" size={18} strokeWidth={1.6} />, meta: `${isDeact ? "deactivated" : "active"} · admin`, body: deactivation });
  }

  /* -------------------------------- dialogs ------------------------------ */
  const editVisOptions = admin
    ? [{ value: "private", label: "Private" }, { value: "shared", label: "Shared" }, { value: "community", label: "Community" }, { value: "public", label: "Public" }]
    : [{ value: "private", label: "Private" }, { value: "shared", label: "Shared" }, { value: "community", label: "Community" }];

  const delProp = dialog?.kind === "delprop" ? dialog.row : null;

  return (
    <div className={styles.container}>
      {backButton}
      {header}
      {faultPanel}

      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      {/* ----------------------- Edit metadata (json-patch) ----------------- */}
      <FormDialog
        open={dialog?.kind === "edit"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        verb={VERBS.edit}
        resourceType="images"
        submit={{
          disabled: !edit.name.trim() || minDiskError != null || minRamError != null,
          disabledReason: minDiskError ?? minRamError ?? undefined,
        }}
        onSubmit={() =>
          actions.editMetadata({
            name: edit.name,
            visibility: edit.visibility,
            minDisk: Number(edit.minDisk) || 0,
            minRam: Number(edit.minRam) || 0,
            protected: edit.protected,
          })
        }
        groups={[
          {
            columns: 1,
            fields: [
              {
                id: "cf-img-name",
                label: "Name",
                required: true,
                control: <Input id="cf-img-name" value={edit.name} onChange={(e) => setEdit((s) => ({ ...s, name: e.target.value }))} />,
              },
              {
                label: "Visibility",
                control: (
                  <SegmentedControl
                    aria-label="Visibility"
                    value={edit.visibility}
                    options={editVisOptions}
                    onChange={(v) => setEdit((s) => ({ ...s, visibility: v as ImageVisibility }))}
                  />
                ),
              },
              {
                id: "cf-img-mindisk",
                label: "Min disk (GiB)",
                error: minDiskError,
                // `aria-invalid` / `aria-describedby` are wired by FormField
                // from `error` + the field id — never hand-rolled here.
                control: <Input id="cf-img-mindisk" type="number" min={0} value={edit.minDisk} onChange={(e) => setEdit((s) => ({ ...s, minDisk: e.target.value }))} />,
              },
              {
                id: "cf-img-minram",
                label: "Min RAM (MiB)",
                error: minRamError,
                control: <Input id="cf-img-minram" type="number" min={0} value={edit.minRam} onChange={(e) => setEdit((s) => ({ ...s, minRam: e.target.value }))} />,
              },
              {
                label: "Protected",
                control: (
                  <Switch
                    aria-label="Protected"
                    checked={edit.protected}
                    label={edit.protected ? "Protected" : "Not protected"}
                    onChange={(c) => setEdit((s) => ({ ...s, protected: c }))}
                  />
                ),
              },
            ],
          },
          // disk_format / container_format are immutable once image data exists
          // — they appear in a read-only group.
          {
            title: "Immutable post-data",
            variant: "readonly",
            fields: [
              { label: "Disk format", type: "mono", value: view.diskFormat },
              { label: "Container format", type: "mono", value: view.containerFormat },
            ],
          },
        ]}
      />

      {/* ------------------------- Download via CLI -------------------------- */}
      {/* Skyline-console has no in-browser image download; a Blob-download OOMs/
          hangs the tab for multi-GB images. Instead, hand the operator the exact
          `openstack image save` command to run locally. */}
      <ViewDialog
        open={dialog?.kind === "downloadcli"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        verb={VERBS.save}
        resourceType="images"
        subject={view.name || view.id}
        commands={[
          {
            label: "Save the image data to a file with the OpenStack CLI:",
            value: imageSaveCommand(view),
          },
        ]}
      />

      {/* ------------------------------- Tags ------------------------------- */}
      {/* The one shared Edit-tags dialog, the same one routers / networks /
          ports / load balancers open. */}
      <EditTagsDialog
        tags={view.tags}
        open={dialog?.kind === "tags"}
        onClose={() => setDialog(null)}
        onSubmit={(tags) => actions.editTags(tags)}
        // Glance's rule, not Nova's (the dialog's default). Glance's image
        // schema caps a tag at 255 characters and constrains nothing else, so
        // the Nova default would refuse tags this service accepts.
        validate={glanceTagRule}
      />

      {/* ------------------------- Delete (type-confirm) -------------------- */}
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        onConfirm={() => { void actions.deleteImage(); }}
        verb={VERBS.delete}
        resourceType="images"
        targets={view.name ? [{ id: view.id, name: view.name }] : []}
        gate
        confirmDisabled={view.name === ""}
        consequence="The image record and its backing data are removed. Instances already booted from it keep running. This action cannot be undone."
      />

      {/* ---------------------- protected delete blocker -------------------- */}
      {/* A Delete confirm that PREFLIGHTS to a blocked "Protection" section, with
          "Unprotect image" as the footer secondary — the same DialogSection
          blocker treatment networks-detail and routers-detail use for their
          in-use-dependent blockers, not a bespoke tone. When `secondary` is set
          on a blocker, ConfirmDialog hides the primary confirm button entirely,
          so `onConfirm` never fires. */}
      <ConfirmDialog
        open={dialog?.kind === "blocker"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        onConfirm={() => {}}
        verb={VERBS.delete}
        resourceType="images"
        targets={[{ id: view.id, name: view.name }]}
        reason="it is protected, so unprotect it first and then delete"
        preflight={[
          {
            title: "Protection",
            icon: <ImgGlyph name="fileLock" />,
            count: "protected",
            state: "blocked",
            items: [
              {
                name: "protected = true",
                icon: <ImgGlyph name="fileLock" />,
                note: "Unprotecting clears the image’s protection flag, after which it can be deleted.",
              },
            ],
          },
        ]}
        secondary={{
          label: "Unprotect image",
          // shieldOff, the same mark as the More-menu Unprotect item above.
          icon: <ImgGlyph name="shieldOff" />,
          onClick: () => { actions.protect(false); setDialog(null); },
        }}
      />

      {/* ----------------------- Remove property confirm -------------------- */}
      <ConfirmDialog
        open={dialog?.kind === "delprop"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        onConfirm={() => { if (delProp) actions.removeProperty(delProp.key); }}
        verb={VERBS.remove}
        resourceType="Property"
        targets={delProp ? [{ id: delProp.key, name: delProp.key }] : []}
        consequence={delProp ? `Its current value is ${delProp.value}.` : undefined}
      />

    </div>
  );
}

/* -------------------------------- wrapper --------------------------------- */

export function ImagesDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id;

  const { session, resolved } = useAuthenticatedSession();


  // Admin is inferred from the active-project role names (the only admin signal
  // the app carries — see auth.isAdminRoles); it gates the admin-only visibility
  // option and the Deactivation section.
  const admin = isAdminRoles(session?.roles);
  const gateSession: EditGateSession = { projectId: session?.project.id, isAdmin: admin };

  // PRIMARY direct-Glance read drives page state; properties ride ON the
  // image object, so they share its state too.
  const detail = useImageDetail(id);
  const view: ImageDetailView = detail.view ?? emptyImageView(id);

  const actions = useImageDetailActions(view);

  // Properties come WITH the image, so they share the primary read's state.
  const sectionState = (): SectionReadState => {
    if (detail.pageState === "loading") return "loading";
    if (detail.pageState === "error") return "error";
    return "ready";
  };

  const onRetry = React.useCallback(() => {
    detail.refetch();
  }, [detail]);

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="images">
      <ImagesDetailScreen
        view={view}
        admin={admin}
        gateSession={gateSession}
        pageState={detail.pageState}
        faultDetail={detail.faultDetail}
        sectionState={sectionState}
        actions={actions}
        onCreateReplacement={(href) => router.push(href)}
        onRetry={onRetry}
        onBack={() => router.push("/images")}
      />
    </ConsoleShell>
  );
}
