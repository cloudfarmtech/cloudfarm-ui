"use client";

import * as React from "react";

import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/patterns/FormDialog";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";
import { astralCharError, maxLengthError } from "@/lib/validation/field-rules";

import { SNAP_PATH, SnapGlyph, SnapshotIcon } from "@/components/icons";

/** Cinder stores both as varchar(255) — over that it silently truncates the value. */
const TEXT_MAX = 255;
import type { VolumeCandidate } from "./snapshot-config";
import styles from "./snapshot.module.css";

export interface CreateSnapshotValues {
  volumeId: string;
  /** Resolved source-volume name (for the toast). */
  sourceName: string;
  name: string;
  description: string;
  force: boolean;
}

interface CreateSnapshotDialogProps {
  open: boolean;
  onClose: () => void;
  /** Candidate source volumes — `available` plus selectable `in-use` ones. */
  volumes: VolumeCandidate[];
  /** Fired with the create payload, sent to
   *  `POST /snapshots { volume_id, name?, description?, force? }`. */
  onCreate?: (values: CreateSnapshotValues) => void;
}

// The Create dialog's FIRST field is a resource picker. Picking an `in-use`
// (attached) volume reveals a REQUIRED Force toggle (Cinder 400s on an attached
// volume without `force`) through the dialog's conditional (`hidden`) group.
export function CreateSnapshotDialog(props: CreateSnapshotDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <CreateSnapshotDialogBody key={resetKey} {...props} />;
}

function CreateSnapshotDialogBody({ open, onClose, volumes, onCreate }: CreateSnapshotDialogProps) {
  const [volumeId, setVolumeId] = React.useState("");
  const [force, setForce] = React.useState(false);
  const [name, setName] = React.useState("");
  const [desc, setDesc] = React.useState("");

  const sel = volumes.find((x) => x.id === volumeId) ?? null;
  const inUse = !!sel && sel.status === "in-use";
  // Length AND character class, on both text fields. Cinder quietly keeps only
  // the first 255 characters of a longer value, and an emoji in either field
  // comes back as an opaque 500.
  // `astralCharError`, not a charset allow-list — Cyrillic and CJK names are
  // accepted by Cinder and must stay accepted.
  const nameError = maxLengthError(name, TEXT_MAX, "Name") ?? astralCharError(name, "Name");
  const descError =
    maxLengthError(desc, TEXT_MAX, "Description") ?? astralCharError(desc, "Description");
  const forceNeeded = inUse;
  const forceOk = !forceNeeded || force;
  const canSubmit = !!volumeId && !nameError && !descError && forceOk;
  const blockedReason = canSubmit
    ? undefined
    : !volumeId
      ? "Select a source volume"
      : (nameError ??
        descError ??
        "Confirm the forced snapshot of this attached volume");

  const options: ComboboxOption[] = volumes.map((x) => ({
    value: x.id,
    label: x.name,
    description: `${x.size} GiB · ${x.status === "in-use" ? `In use · ${x.attached}` : "Available"}`,
  }));

  const namePlaceholder = sel ? `${sel.name}-snap` : "e.g. web-data-snap";

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.create}
      resourceType="volume-snapshots"
      size="standard"
      groups={[
        {
          // source-volume picker — the one genuinely-new field on a create dialog
          fields: [
            {
              id: "cf-snap-source",
              label: "Source volume",
              required: true,
              control: (
                <>
                  <Combobox
                    id="cf-snap-source"
                    value={volumeId}
                    options={options}
                    placeholder="Search volumes by name…"
                    emptyText="No matching volumes"
                    onChange={(val) => { setVolumeId(val); setForce(false); }}
                  />
                  {sel ? (
                    <div className={styles.sourceMeta}>
                      <span className={styles.sourceMetaIcon}><SnapGlyph d={SNAP_PATH.restore} size={14} sw={1.7} /></span>
                      <span className={styles.sourceMetaSize}>{sel.size} GiB</span>
                      <span>·</span>
                      <span className={inUse ? styles.sourceMetaInUse : styles.sourceMetaAvailable}>
                        {inUse ? `In use · ${sel.attached}` : "Available"}
                      </span>
                    </div>
                  ) : null}
                </>
              ),
            },
          ],
        },
        {
          // Force — revealed ONLY for an in-use volume (Cinder 400s without it).
          hidden: !inUse,
          fields: [
            {
              label: "Force snapshot of an attached volume",
              required: true,
              control: <Switch checked={force} aria-label="Force snapshot" onChange={setForce} />,
            },
          ],
        },
        {
          fields: [
            {
              id: "cf-snap-name",
              label: "Name",
              error: nameError,
              control: (
                <Input
                  id="cf-snap-name"
                  value={name}
                  placeholder={namePlaceholder}
                  aria-invalid={!!nameError || undefined}
                  aria-describedby={nameError ? "cf-snap-name-error" : undefined}
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
            {
              id: "cf-snap-desc",
              label: "Description",
              error: descError,
              control: (
                <Textarea
                  id="cf-snap-desc"
                  rows={2}
                  value={desc}
                  placeholder="Optional — why this snapshot exists"
                  aria-invalid={!!descError || undefined}
                  aria-describedby={descError ? "cf-snap-desc-error" : undefined}
                  onChange={(e) => setDesc(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
      note={
        inUse ? (
          <>
            Snapshotting without quiescing the guest yields a <strong>crash-consistent</strong> snapshot.
            Flush writes or quiesce the filesystem first. Required to snapshot an in-use volume.
          </>
        ) : (
          "Captures the volume’s current contents almost instantly. The snapshot initially shares unchanged data with the source and uses more storage as its contents change."
        )
      }
      noteTone={inUse ? "warning" : "info"}
      submit={{
        disabled: !canSubmit,
        disabledReason: blockedReason,
        // Entity glyph on the primary submit. SnapshotIcon is the same Lucide
        // Camera mark the entity glyph home (icons.tsx SnapshotIcon) and the
        // list header/empty-state draw.
        icon: <SnapshotIcon size={16} strokeWidth={1.7} />,
      }}
      onSubmit={() => {
        if (!sel) return;
        onCreate?.({ volumeId, sourceName: sel.name, name: name.trim(), description: desc.trim(), force });
      }}
    />
  );
}
