"use client";

/**
 * buckets-detail-dialogs.tsx — the object browser's dialogs, each a shared
 * contract with no local variant. The main ones:
 *
 *   Upload         → FormDialog  (destination context + drop zone + the picked set)
 *   Delete         → ConfirmDialog (facts band carries the REAL expanded count)
 *   Upload report  → ViewDialog + DialogSection (the breakdown a toast cannot hold)
 *
 * Share, Change ACL and Rotate signing key are deliberately NOT here: all three
 * are tempurl/ACL work the object browser does not offer.
 */

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup } from "@/components/ui/radio-group";
import { FolderPicker, type FolderPickerEntry } from "@/components/ui/folder-picker";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { FormDialog } from "@/components/patterns/FormDialog";
import { ViewDialog } from "@/components/patterns/ViewDialog";
import type { DialogSectionItem, DialogSectionProps } from "@/components/patterns/DialogSection";
import { ProgressRail } from "@/components/ui/progress-rail";
import type { Transfer } from "@/lib/transfers-store";
import { s3CodeMessage } from "@/lib/openstack/s3/errors";
import { OBJECT_KEY_MAX_BYTES } from "@/lib/openstack/swift";
import { RESOLUTION_NOTE, type ConflictResolution } from "./_lib/upload-conflicts";
import { Glyph } from "@/components/icons";
import { VERBS } from "@/lib/notifications";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { formatDateTime, formatSize } from "@/lib/format";
import type { BrowserEntry } from "@/hooks/use-bucket-objects";
import type { DeleteExpansion } from "@/hooks/use-bucket-object-actions";
import type { PendingUpload } from "@/hooks/use-bucket-uploads";
import { readDroppedFiles, readPickedFiles } from "@/hooks/use-bucket-uploads";

import styles from "./buckets-detail.module.css";

/* --------------------------------- upload ---------------------------------- */

export function UploadDialog(props: {
  open: boolean;
  bucket: string;
  prefix: string;
  onClose: () => void;
  onSubmit: (files: PendingUpload[]) => void;
}) {
  // A dialog reopened after a previous upload must not offer the previous
  // selection — the destination may have changed under it.
  const resetKey = useDialogResetKey(props.open);
  return <UploadDialogBody key={resetKey} {...props} />;
}

function UploadDialogBody({
  open,
  bucket,
  prefix,
  onClose,
  onSubmit,
}: {
  open: boolean;
  bucket: string;
  prefix: string;
  onClose: () => void;
  onSubmit: (files: PendingUpload[]) => void;
}) {
  const [picked, setPicked] = React.useState<PendingUpload[]>([]);
  const [dragging, setDragging] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const destination = prefix ? `${bucket}/${prefix}` : `${bucket}/`;

  const dropZone = (
    <div
      className={`${styles.dropZone} ${dragging ? styles.dropZoneActive : ""}`}
      onDragEnter={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
        void readDroppedFiles(e.dataTransfer)
          .then(setPicked)
          // A drop the browser refuses to enumerate leaves the picked set alone,
          // rather than becoming an uncaught rejection no boundary sees.
          .catch(() => {});
      }}
    >
      <span className={styles.dropZoneGlyph}>
        <Glyph name="upload" size={22} strokeWidth={1.6} />
      </span>
      <span className={styles.dropZoneText}>
        Drop files here, or{" "}
        <button type="button" className={styles.dropZoneBrowse} onClick={() => inputRef.current?.click()}>
          browse
        </button>
      </span>
      <span className={styles.dropZoneHint}>Folders upload with their structure intact.</span>
      <input
        ref={inputRef}
        type="file"
        multiple
        aria-label="Choose files to upload"
        className={styles.hiddenInput}
        onChange={(e) => {
          setPicked(readPickedFiles(e.target.files));
          // Clear the control so re-picking the SAME file still fires change.
          e.target.value = "";
        }}
      />
    </div>
  );

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.upload}
      resourceType="files"
      onSubmit={() => {
        onSubmit(picked);
        onClose();
      }}
      groups={[
        {
          fields: [
            {
              // Context, not a locked choice: a top label like every other
              // field, the value on the muted field surface, no lock glyph.
              label: "Destination",
              control: (
                <div className={styles.contextValue}>
                  <span className={styles.contextValueText} title={destination}>
                    {destination}
                  </span>
                </div>
              ),
            },
            { label: "Files", required: true, control: dropZone },
          ],
        },
        {
          variant: "readonly",
          hidden: picked.length === 0,
          fields: picked.map((p) => ({
            label: p.relativePath,
            value: `${formatSize(p.file.size, "B") ?? "—"}${p.file.type ? ` · ${p.file.type}` : ""}`,
          })),
        },
      ]}
      submit={{
        label: picked.length > 0 ? `Upload ${picked.length} ${picked.length === 1 ? "file" : "files"}` : "Upload",
        disabled: picked.length === 0,
        disabledReason: "Choose at least one file.",
      }}
    />
  );
}

/* --------------------------------- delete ---------------------------------- */

/**
 * The consequence sentence.
 *
 * A folder in the selection changes what the action MEANS — Swift has no
 * recursive delete, so the app is about to list the prefix and remove
 * everything under it. The sentence has to say so before the confirm, not after.
 *
 * `total` carries the expanded object count for a MULTI-target selection.
 * `ConfirmDialog` ignores its `facts` band on a bulk confirm by contract
 * (per-target detail cannot summarize across a batch), so without this clause
 * selecting three folders would confirm a delete of an unstated number of
 * objects — losing exactly the guarantee the list-then-confirm design exists to
 * provide. A single target keeps its number in the facts band, where it reads
 * better; `total` is only passed when there is more than one.
 */
export function deleteConsequence(anyFolder: boolean, total?: number | null): string {
  const head = anyFolder
    ? "Everything inside a deleted folder is removed with it."
    : "The object is removed immediately.";
  const scope =
    total != null ? ` ${total} ${total === 1 ? "object" : "objects"} will be deleted.` : "";
  return `${head}${scope} This action cannot be undone.`;
}

export function DeleteEntriesDialog({
  open,
  targets,
  expansion,
  expanding,
  expansionFailed,
  onClose,
  onConfirm,
}: {
  open: boolean;
  targets: BrowserEntry[];
  expansion: DeleteExpansion | null;
  expanding: boolean;
  expansionFailed: boolean;
  onClose: () => void;
  onConfirm: (expansion: DeleteExpansion) => void;
}) {
  const anyFolder = targets.some((t) => t.kind === "folder");
  const allFolders = targets.length > 0 && targets.every((t) => t.kind === "folder");
  const single = targets.length === 1 ? targets[0] : null;

  // Facts are what the delete CARRIES OFF — the size of the loss, seen before
  // confirming. There is no "Folder" fact: the folder is where the object LIVES,
  // which the operator is already browsing, and it survives the delete.
  // Location is not loss.
  //
  // A folder's object count is shown: it is the size of the loss, and it is the
  // whole guarantee the list-then-confirm design exists to provide — the
  // expansion runs BEFORE the confirm can be pressed precisely so this number
  // can be shown.
  const facts = single
    ? single.kind === "folder"
      ? [
          {
            label: "Objects",
            value: expansion ? String(expansion.names.length) : "Counting…",
          },
        ]
      : [{ label: "Size", value: formatSize(single.bytes, "B") ?? "—" }]
    : undefined;

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      tone="destructive"
      verb={VERBS.delete}
      resourceType={allFolders ? "folder" : "object"}
      targets={targets.map((t) => ({
        id: t.id,
        name: t.kind === "folder" ? `${t.label}/` : t.label,
      }))}
      consequence={deleteConsequence(anyFolder, single ? null : (expansion?.names.length ?? null))}
      facts={facts}
      // The confirm stays shut until the expansion has said how much this
      // removes. Confirming into an unknown count would be an unbounded
      // destructive action.
      confirmDisabled={expanding || expansionFailed || expansion == null}
      confirmDisabledReason={
        expansionFailed
          ? "Couldn’t read this folder’s contents. Retry in a moment."
          : "Still counting what this removes."
      }
      onConfirm={() => {
        if (!expansion) return;
        onConfirm(expansion);
      }}
    />
  );
}

/* ------------------------------ upload report ------------------------------ */

/** The info-tinted overlay that names where a drop will land. */
export function DropOverlay({ destination }: { destination: string }) {
  return (
    <div className={styles.dropOverlay}>
      <div className={styles.dropInner}>
        <span className={styles.dropGlyph}>
          <Glyph name="upload" size={30} strokeWidth={1.6} />
        </span>
        <span className={styles.dropTitle}>Drop to upload</span>
        <span className={styles.dropDestination}>{destination}</span>
      </div>
    </div>
  );
}

/** Footer Load-more control. Shared Button; never Prev/Next — the cursor is a
 *  marker, so there is no page to go back to. */
export function LoadMoreButton({ onClick, pending }: { onClick: () => void; pending: boolean }) {
  return (
    <Button variant="outline" size="sm" onClick={onClick} disabled={pending}>
      {pending ? "Loading…" : "Load more"}
    </Button>
  );
}

/* ------------------------------- new folder -------------------------------- */

/**
 * Create a folder.
 *
 * The note is not decoration. A folder here is a zero-byte marker object, not a
 * record the store keeps — so it disappears again the moment nothing inside it
 * is left, and an operator who created one and came back to an empty listing
 * would otherwise think the create failed.
 */
export function NewFolderDialog(props: {
  open: boolean;
  bucket: string;
  prefix: string;
  /** Folder names already at this level, for the duplicate check. */
  existingFolders: string[];
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <NewFolderDialogBody key={resetKey} {...props} />;
}

function NewFolderDialogBody({
  open,
  bucket,
  prefix,
  existingFolders,
  onClose,
  onSubmit,
}: {
  open: boolean;
  bucket: string;
  prefix: string;
  existingFolders: string[];
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = React.useState("");

  // A slash would create a nested path the operator did not ask for, silently.
  const error = name.includes("/")
    ? "A folder name can’t contain a slash."
    : existingFolders.includes(name)
      ? "This folder is already here."
      : null;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.create}
      resourceType="folder"
      size="narrow"
      onSubmit={() => {
        if (!name || error) return;
        onSubmit(name);
        onClose();
      }}
      groups={[
        {
          fields: [
            {
              id: "folder-name",
              label: "Name",
              required: true,
              error: error ?? undefined,
              hint: `Created inside ${prefix || `${bucket}/`}. No slashes, and the full path is ${OBJECT_KEY_MAX_BYTES} bytes or fewer.`,
              control: (
                <Input
                  id="folder-name"
                  value={name}
                  placeholder="e.g. images"
                  aria-invalid={!!error}
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
      note="A folder is a naming convention, not a record: it disappears again as soon as nothing inside it is left."
      submit={{
        label: "Create folder",
        disabled: !name || !!error,
        disabledReason: !name ? "Enter a name" : "Fix the name first",
      }}
    />
  );
}

/* --------------------------------- rename ---------------------------------- */

/**
 * Rename one object.
 *
 * The NAME FIELD and nothing else. The folder is not changing and the operator
 * opened this from a row inside it, so a read-only panel restating the folder
 * would put a fact they did not ask for above the one they came to change.
 *
 * The note states the mechanism because there is no rename verb in the store:
 * it copies, then deletes. That makes it NON-ATOMIC, and a failure between the
 * two steps leaves both copies — which the operator has to know before they
 * start, not after.
 */
export function RenameObjectDialog(props: {
  open: boolean;
  target: BrowserEntry | null;
  /** Object names already in this folder, for the clash check. */
  siblingNames: string[];
  onClose: () => void;
  onSubmit: (target: BrowserEntry, nextLabel: string) => void;
}) {
  // Keyed on the target too, not just the open edge: a row's own "Rename" can
  // retarget this dialog to a different entry without `open` going false.
  const resetKey = useDialogResetKey(props.open, props.target?.id);
  return <RenameObjectDialogBody key={resetKey} {...props} />;
}

function RenameObjectDialogBody({
  open,
  target,
  siblingNames,
  onClose,
  onSubmit,
}: {
  open: boolean;
  target: BrowserEntry | null;
  siblingNames: string[];
  onClose: () => void;
  onSubmit: (target: BrowserEntry, nextLabel: string) => void;
}) {
  const [name, setName] = React.useState(target?.label ?? "");

  const clash = target != null && name !== target.label && siblingNames.includes(name);
  const error = clash ? "An object with this name is already in this folder." : null;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.rename}
      resourceType="object"
      // One field. `standard`, not the form role's `wide` default.
      size="standard"
      onSubmit={() => {
        if (!target || !name || error) return;
        onSubmit(target, name);
        onClose();
      }}
      groups={[
        {
          fields: [
            {
              id: "object-name",
              label: "Name",
              required: true,
              error: error ?? undefined,
              control: (
                <Input
                  id="object-name"
                  value={name}
                  aria-invalid={!!error}
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
      note="Renaming copies the object to the new name and then deletes the old one."
      submit={{
        label: "Rename object",
        disabled: !name || !!error,
        disabledReason: !name ? "Enter a name" : "Fix the name first",
      }}
    />
  );
}

/* ---------------------------------- move ----------------------------------- */

/**
 * Move one object to another folder in the same bucket.
 *
 * Opens in the object's CURRENT folder, so the submit starts held closed:
 * seeding the root would arm a copy-then-delete on the first click.
 *
 * Three fields in one stack, and the shape is deliberate. The object is a
 * LABELLED FIELD rather than a muted summary card — a card around the one fact
 * that is NOT changing made it look heavier than the one that is. And the
 * resulting path gets a field of its own rather than a caption inside the
 * browse card, because it is a value the operator reads and copies.
 */
export function MoveObjectDialog({
  open,
  bucket,
  prefix,
  target,
  destination,
  folders,
  foldersState,
  onFoldersRetry,
  onDestinationChange,
  onClose,
  onSubmit,
}: {
  open: boolean;
  bucket: string;
  /** The folder the object is in now. */
  prefix: string;
  target: BrowserEntry | null;
  destination: string;
  folders: FolderPickerEntry[];
  foldersState?: "ready" | "loading" | "error";
  onFoldersRetry?: () => void;
  onDestinationChange: (next: string) => void;
  onClose: () => void;
  onSubmit: (target: BrowserEntry, destination: string) => void;
}) {
  const unchanged = destination === prefix;
  const resultKey = target ? `${bucket}/${destination}${target.label}` : "";

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.move}
      resourceType="object"
      onSubmit={() => {
        if (!target || unchanged) return;
        onSubmit(target, destination);
        onClose();
      }}
      groups={[
        {
          fields: [
            {
              // The id wires `<label htmlFor>` to the input; without it the
              // label points at nothing and the read-only value is unnamed to
              // a screen reader (axe `label`, critical).
              id: "move-object",
              label: "Object",
              control: (
                <Input
                  id="move-object"
                  value={target ? `${prefix}${target.label}` : ""}
                  mono
                  readOnly
                />
              ),
            },
          ],
        },
        {
          fields: [
            {
              label: "Destination folder",
              required: true,
              control: (
                <FolderPicker
                  bucket={bucket}
                  path={destination}
                  entries={folders}
                  state={foldersState}
                  onRetry={onFoldersRetry}
                  onPathChange={onDestinationChange}
                />
              ),
            },
          ],
        },
        {
          fields: [
            {
              id: "move-result",
              label: "New object path",
              control: <Input id="move-result" value={resultKey} mono readOnly />,
            },
          ],
        },
      ]}
      note="Moving copies the object to the new folder and then deletes the original."
      submit={{
        label: "Move object",
        disabled: unchanged,
        disabledReason: unchanged ? "Choose a different folder" : undefined,
      }}
    />
  );
}

/* ---------------------------- unfinished uploads --------------------------- */

export interface UnfinishedUpload {
  key: string;
  uploadId: string;
  initiatedAt: string | null;
  /** Bytes the parts already sent are holding, when the store reports them. */
  heldBytes: number | null;
}

/**
 * The uploads that were begun and never finished.
 *
 * This surface exists because those parts are otherwise INVISIBLE. They appear
 * in no object listing, nothing can read them, and they hold storage until
 * something aborts them — `ListMultipartUploads` is the only thing that can see
 * them at all.
 *
 * A ViewDialog whose errand ends in an act, so it carries the primary.
 */
export function UnfinishedUploadsDialog({
  open,
  bucket,
  uploads,
  onClose,
  onAbort,
  onAbortAll,
}: {
  open: boolean;
  bucket: string;
  uploads: UnfinishedUpload[];
  onClose: () => void;
  onAbort: (upload: UnfinishedUpload) => void;
  onAbortAll: () => void;
}) {
  const held = uploads.reduce((sum, u) => sum + (u.heldBytes ?? 0), 0);
  const heldLabel = formatSize(held, "B") ?? "—";

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.view}
      resourceType="unfinished uploads"
      subject={bucket}
      notice={`An upload that was interrupted leaves the parts it managed to send. They hold ${heldLabel} in this bucket, appear in no listing, and nothing can read them.`}
      sections={[
        {
          title: "Unfinished",
          count: `${uploads.length} ${uploads.length === 1 ? "upload" : "uploads"}`,
          state: "blocked",
          items: uploads.map((upload) => ({
            name: upload.key,
            sub: upload.initiatedAt ? `started ${formatDateTime(upload.initiatedAt)}` : undefined,
            meta: upload.heldBytes != null ? (formatSize(upload.heldBytes, "B") ?? "—") : "—",
            action: { label: "Abort", onClick: () => onAbort(upload) },
          })),
        },
      ]}
      primary={{
        label: "Abort all",
        tone: "destructive",
        icon: <Glyph name="trash" size={15} strokeWidth={1.7} />,
        onClick: onAbortAll,
      }}
      note="Aborting discards the parts already sent. Nothing that finished uploading is affected."
    />
  );
}

/* ---------------------------- bulk-delete report --------------------------- */

export interface DeleteOutcome {
  deleted: string[];
  failed: Array<{ key: string; code: string; message: string }>;
}

/**
 * What a bulk delete actually did.
 *
 * One request returns BOTH lists: the store answers 200 while refusing
 * individual keys, each with its own reason. A single toast can only say one
 * thing happened, so a partial failure would otherwise be reported as a
 * complete success — the objects that survived would go unnoticed until
 * somebody looked.
 *
 * The failures come FIRST and carry the section's blocked state: they are the
 * reason this dialog opened at all.
 */
export function DeleteReportDialog({
  open,
  bucket,
  outcome,
  onClose,
}: {
  open: boolean;
  bucket: string;
  outcome: DeleteOutcome | null;
  onClose: () => void;
}) {
  const failed = outcome?.failed ?? [];
  const deleted = outcome?.deleted ?? [];

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.delete}
      resourceType="objects"
      subject={bucket}
      notice={`${deleted.length} of ${deleted.length + failed.length} objects were deleted. The rest are still here.`}
      noticeTone="warning"
      sections={[
        {
          title: "Not deleted",
          count: `${failed.length}`,
          state: "blocked",
          items: failed.map((f) => ({
            name: f.key,
            // The store's own reason, per key. A shared sentence would hide
            // that one key failed on permissions and another on a lock. A bare
            // code is a raw API enum, so it reads through the sentence table.
            note: f.message || s3CodeMessage(f.code) || "The object store refused to delete this object.",
          })),
        },
        {
          title: "Deleted",
          count: `${deleted.length}`,
          state: "clear",
          items: deleted.map((key) => ({ name: key })),
          emptyText: "Nothing was deleted.",
        },
      ]}
    />
  );
}

/* -------------------------------- transfers -------------------------------- */

/**
 * The per-file upload panel.
 *
 * Opened from the app-root tray, which is what actually survives a route
 * change; this dialog is that summary's DETAIL VIEW and can be dismissed at any
 * time without stopping anything — which the footer note says out loud rather
 * than leaving the operator to guess.
 *
 * A ViewDialog with sections rather than a table: `DialogSection` is already
 * the treatment for a group of records inside a dialog, and its item shape is
 * an exact fit — `meta` takes the rail, `note` takes the failure reason,
 * `action` takes the per-file cancel or retry. A table here would be a second
 * treatment for the same thing.
 *
 * Sections are what make a mixed drop readable: the rows that need the operator
 * sit at the top under a blocked heading. An EMPTY group is not rendered at all
 * — three headings where two have nothing under them is a report about the
 * absence rather than about the transfers.
 */
export function TransfersDialog({
  open,
  transfers,
  onClose,
  onCancel,
  onRetry,
  onCancelAll,
  onClearFinished,
}: {
  open: boolean;
  transfers: Transfer[];
  onClose: () => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onCancelAll: () => void;
  onClearFinished: () => void;
}) {
  const inFlight = transfers.filter((t) => t.status === "uploading" || t.status === "queued");
  const failed = transfers.filter((t) => t.status === "failed");
  const done = transfers.filter((t) => t.status === "done");
  const cancelled = transfers.filter((t) => t.status === "cancelled");
  const finished = [...done, ...cancelled];

  /**
   * When every transfer targets ONE bucket, the bucket is stated once in the
   * header and each row carries only the folder inside it.
   *
   * `sub` clips left-to-right, so a full key would truncate every row to the
   * same `acme-platform-static-assets/relea…` and cut off the only segment that
   * differs. A mixed set keeps the full destination, because then it IS what
   * differs.
   */
  const buckets = new Set(transfers.map((t) => t.destination.split("/")[0]));
  const oneBucket = buckets.size === 1 ? [...buckets][0] : null;
  const folderOf = (transfer: Transfer) => {
    const full = transfer.destination.replace(/\/$/, "");
    return oneBucket ? full.slice(oneBucket.length + 1) || "bucket root" : full;
  };

  const rail = (transfer: Transfer) => {
    const percent = transfer.bytes ? Math.round((transfer.loaded / transfer.bytes) * 100) : 0;
    const size = formatSize(transfer.bytes, "B") ?? "—";
    // A queued file has nothing to report yet; a finished one states its size
    // rather than "x of x".
    const meta =
      transfer.status === "done"
        ? size
        : transfer.status === "queued"
          ? `Queued · ${size}`
          : `${formatSize(transfer.loaded, "B") ?? "—"} of ${size}`;

    return (
      <ProgressRail
        value={transfer.status === "queued" ? 0 : percent}
        tone={
          transfer.status === "done"
            ? "success"
            : transfer.status === "failed"
              ? "danger"
              : transfer.status === "cancelled"
                ? "muted"
                : "info"
        }
        meta={meta}
        className={styles.transferRail}
        aria-label={`${transfer.name} progress`}
      />
    );
  };

  const item = (transfer: Transfer): DialogSectionItem => ({
    name: transfer.name,
    icon: <Glyph name="file" size={16} strokeWidth={1.6} />,
    sub: folderOf(transfer),
    title: `${transfer.destination}${transfer.name}`,
    meta: rail(transfer),
    // The store's own words. A shared sentence would hide that one file was
    // refused on permissions and another simply lost the connection.
    note: transfer.error,
    noteTone: transfer.error ? "warning" : "info",
    action:
      transfer.status === "uploading" || transfer.status === "queued"
        ? {
            // ICON-ONLY: cancel repeats on every in-flight row, and a column of
            // labelled buttons weighs more than the file names beside them.
            label: `Cancel ${transfer.name}`,
            icon: <Glyph name="xCircle" size={16} strokeWidth={1.7} />,
            onClick: () => onCancel(transfer.id),
          }
        : transfer.status === "failed" || transfer.status === "cancelled"
          ? // A cancelled row is offered again exactly as a failed one is. That
            // recoverability is what lets Cancel all skip a confirm. The label
            // stays — it is one row's exception, not the pattern.
            { label: "Upload again", onClick: () => onRetry(transfer.id) }
          : undefined,
  });

  const plural = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

  const sections: DialogSectionProps[] = [];
  if (inFlight.length) {
    sections.push({
      title: "In progress",
      state: "neutral",
      count: plural(inFlight.length),
      items: inFlight.map(item),
    });
  }
  if (failed.length) {
    sections.push({
      title: "Failed",
      state: "blocked",
      count: plural(failed.length),
      items: failed.map(item),
    });
  }
  if (finished.length) {
    sections.push({
      // "Finished" only once a cancellation is in the group — otherwise every
      // row in it did upload, and "Uploaded" is the truer word.
      title: cancelled.length ? "Finished" : "Uploaded",
      state: "clear",
      count: `${done.length} uploaded${cancelled.length ? ` · ${cancelled.length} cancelled` : ""}`,
      items: finished.map(item),
    });
  }
  if (!transfers.length) {
    sections.push({
      title: "Transfers",
      state: "neutral",
      items: [],
      emptyText: "Nothing is uploading. Drop files onto a bucket to start a transfer.",
    });
  }

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.view}
      resourceType="transfers"
      // The bucket is what the operator identifies the panel by. A set spanning
      // several buckets has no single subject, so the count stands in and every
      // row still carries its own full destination.
      subject={oneBucket ?? (transfers.length ? plural(transfers.length) : undefined)}
      icon={<Glyph name="transfer" size={18} strokeWidth={1.7} />}
      sections={sections}
      notice={
        failed.length
          ? "Some files didn’t upload. They are listed below with the reason. Sending one again only sends that file."
          : undefined
      }
      noticeTone={failed.length ? "warning" : "info"}
      primary={
        inFlight.length
          ? {
              label: "Cancel all",
              tone: "destructive",
              icon: <Glyph name="close" size={15} strokeWidth={1.8} />,
              onClick: onCancelAll,
            }
          : undefined
      }
      secondary={finished.length ? { label: "Clear finished", onClick: onClearFinished } : undefined}
      note={
        inFlight.length
          ? "Closing this dialog doesn’t stop anything. Uploads keep running and the corner summary follows you. Closing the browser tab does stop them."
          : "Uploads run in this browser tab. Closing or reloading it stops anything unfinished."
      }
    />
  );
}

/* ------------------------------ upload conflict ---------------------------- */

export interface UploadConflict {
  /** Path relative to the destination prefix. */
  relativePath: string;
  incomingBytes: number;
  existingBytes: number | null;
  existingModified: string | null;
  /** How many files in this drop are in the same situation. */
  conflictCount: number;
}

/**
 * What to do about an upload landing on a name that is already taken.
 *
 * NOT a confirm: there are THREE outcomes, so the decision is the field. The
 * two objects are compared above it, because "replace" is unrecoverable and the
 * operator needs to see which one they are about to lose.
 *
 * Apply-to-all is what makes a forty-file drop bearable — it asks once. And
 * "Keep both" states the name the file will ACTUALLY get, since the suffix is
 * the console's invention and they have to recognise it in the listing later.
 */
export function OverwriteDialog(props: {
  open: boolean;
  conflict: UploadConflict | null;
  /** The name a "keep both" upload will get. */
  keepName: string;
  onClose: () => void;
  onResolve: (resolution: ConflictResolution, applyToAll: boolean) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <OverwriteDialogBody key={resetKey} {...props} />;
}

function OverwriteDialogBody({
  open,
  conflict,
  keepName,
  onClose,
  onResolve,
}: {
  open: boolean;
  conflict: UploadConflict | null;
  keepName: string;
  onClose: () => void;
  onResolve: (resolution: ConflictResolution, applyToAll: boolean) => void;
}) {
  const [resolution, setResolution] = React.useState<ConflictResolution>("replace");
  const [applyToAll, setApplyToAll] = React.useState(false);

  const more = (conflict?.conflictCount ?? 0) - 1;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.resolve}
      resourceType="upload conflict"
      size="standard"
      onSubmit={() => {
        onResolve(resolution, applyToAll);
        onClose();
      }}
      groups={[
        {
          variant: "readonly",
          columns: 2,
          hint: conflict ? `${conflict.relativePath} already exists.` : undefined,
          fields: [
            {
              label: "In this folder",
              value: conflict
                ? `${formatSize(conflict.existingBytes, "B") ?? "—"}${
                    conflict.existingModified
                      ? ` · ${formatDateTime(conflict.existingModified)}`
                      : ""
                  }`
                : "—",
            },
            {
              label: "Uploading",
              value: conflict ? (formatSize(conflict.incomingBytes, "B") ?? "—") : "—",
            },
          ],
        },
        {
          fields: [
            {
              label: "What should happen",
              required: true,
              control: (
                <RadioGroup
                  aria-label="What should happen"
                  value={resolution}
                  onChange={(value) => setResolution(value as ConflictResolution)}
                  options={[
                    { value: "replace", label: "Replace the object that is there" },
                    { value: "keep", label: `Keep both — upload as ${keepName}` },
                    { value: "skip", label: "Skip this file" },
                  ]}
                />
              ),
              hint: RESOLUTION_NOTE[resolution],
            },
          ],
        },
        ...(more > 0
          ? [
              {
                // The shared check shape, not a local row drawn inside an
                // empty-labelled generic field.
                fields: [
                  {
                    check: {
                      label: `Do the same for the other ${more} ${more === 1 ? "file" : "files"}`,
                      checked: applyToAll,
                      onChange: setApplyToAll,
                    },
                  },
                ],
              },
            ]
          : []),
      ]}
      submit={{ label: "Continue" }}
    />
  );
}
