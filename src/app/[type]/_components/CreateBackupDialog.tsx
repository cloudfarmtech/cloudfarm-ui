"use client";

import * as React from "react";

import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  canIncremental as canIncrementalGate,
} from "@/lib/openstack/backup-incremental";
import { FormDialog } from "@/components/patterns/FormDialog";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";
import { astralCharError, maxLengthError } from "@/lib/validation/field-rules";

import { BK_PATH, BkGlyph } from "@/components/icons";

/** Cinder stores both as varchar(255) — over that the value is SILENTLY cut. */
const TEXT_MAX = 255;
import type { VolumeCandidate } from "./backup-config";
import styles from "./backup.module.css";

export interface CreateBackupValues {
  volumeId: string;
  /** Resolved source-volume name (for the toast). */
  sourceName: string;
  name: string;
  description: string;
  /** Auto-set true ONLY when the picked volume is in-use (Cinder needs it). */
  force: boolean;
  /** Incremental backup (advanced) — requires a prior backup to chain off. */
  incremental: boolean;
}

interface CreateBackupDialogProps {
  open: boolean;
  onClose: () => void;
  /** Candidate source volumes — `available` plus selectable `in-use` ones. */
  volumes: VolumeCandidate[];
  /** Volumes that already have ≥1 `available` backup (any incrementalness) — a
   *  base to chain off; gates the incremental toggle. */
  hasFull: Record<string, boolean>;
  /** Latest `available` backup's SIZE per volume_id (any incrementalness).
   *  An incremental additionally requires `volume.size === this` —
   *  Cinder rejects (async, `Error` status) an incremental against a base taken
   *  before the volume grew. Optional / defaults to `{}` — a volume present only
   *  in `hasFull` with no known size is treated as a match (fail-open when size
   *  data isn't available). */
  fullBackupSize?: Record<string, number>;
  /** Fired with the create payload; the caller issues
   *  `POST /backups { volume_id, name?, description?, force?, incremental? }`. */
  onCreate?: (values: CreateBackupValues) => void;
}

function today(): string {
  return new Date().toISOString().slice(0, 10).replace(/-/g, "");
}

// The Create dialog's FIRST field is a resource picker. Force is AUTO-SET for an
// in-use (attached) volume — no manual checkbox; an info note explains it.
// The incremental toggle (advanced, default off) needs a prior backup to chain
// off — AND the volume must still be the same size as that base.
// Cinder auto-bases a new incremental on the volume's LATEST `available` backup
// (which may itself be incremental) and rejects (async 400 → a stuck `Error`
// backup) one taken after the source volume grew past that base's size.
export function CreateBackupDialog(props: CreateBackupDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <CreateBackupDialogBody key={resetKey} {...props} />;
}

function CreateBackupDialogBody({
  open,
  onClose,
  volumes,
  hasFull,
  fullBackupSize = {},
  onCreate,
}: CreateBackupDialogProps) {
  const [volumeId, setVolumeId] = React.useState("");
  const [name, setName] = React.useState("");
  const [desc, setDesc] = React.useState("");
  const [incremental, setIncremental] = React.useState(false);

  const sel = volumes.find((x) => x.id === volumeId) ?? null;
  const inUse = !!sel && sel.status === "in-use";
  // Length AND character class, on both text fields — the same rule and the
  // same bound the snapshot dialog applies to the same Cinder columns.
  const nameError = maxLengthError(name, TEXT_MAX, "Name") ?? astralCharError(name, "Name");
  const descError =
    maxLengthError(desc, TEXT_MAX, "Description") ?? astralCharError(desc, "Description");
  const hasBase = !!sel && !!hasFull[sel.id];
  // A volume with no recorded full-backup size (older data, or a volume absent
  // from the size map) is treated as a match — additive gate, never a NEW block
  // beyond "no base at all" when size data isn't available. The gate itself is
  // the shared primitive in src/lib/openstack/backup-incremental, so
  // this dialog and the volume-scoped Create backup action can never disagree.
  const fullSize = sel ? fullBackupSize[sel.id] : undefined;
  const base = { hasBase, baseSize: fullSize };
  const canIncremental = !!sel && canIncrementalGate(base, sel.size);
  // Drives disabled/reason display off the SELECTION, not the toggle state — a
  // disabled switch can never be flipped on to "discover" why it's blocked.
  const incBlocked = !!sel && !canIncremental;
  const incInvalid = incremental && incBlocked;
  const canSubmit = !!volumeId && !nameError && !descError && !incInvalid;
  const blockedReason = canSubmit
    ? undefined
    : !volumeId
      ? "Select a source volume"
      : (nameError ?? descError ?? "This volume cannot take an incremental backup yet");

  // The incremental toggle is the operator's own choice, not derived state;
  // this only steps in to turn it off once the selected volume becomes
  // ineligible (a different volume picked, or the eligibility gate itself
  // changes), the same "correct an out-of-range choice" shape as the LB
  // provider/protocol cascade. Never fires while the toggle is off or the
  // volume still qualifies.
  React.useEffect(() => {
    if (incremental && sel && !canIncremental) setIncremental(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only on volume/eligibility change, not every incremental toggle
  }, [sel, canIncremental]);

  const options: ComboboxOption[] = volumes.map((x) => ({
    value: x.id,
    label: x.name,
    description: `${x.size} GiB · ${x.status === "in-use" ? `In use · ${x.attached}` : "Available"}`,
  }));

  const placeholder = sel ? `${sel.name}-bk-${today()}` : "e.g. web-data-full";

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.create}
      resourceType="backups"
      size="standard"
      submit={{
        disabled: !canSubmit,
        disabledReason: blockedReason,
        // Entity glyph on the primary submit: the archive glyph on 'Create backup'.
        icon: <BkGlyph d={BK_PATH.archive} size={16} sw={1.7} />,
      }}
      note={
        inUse ? (
          <>
            This volume is attached, so the backup runs{" "}
            <strong className={styles.forceNoteStrong}>forced</strong> and captures a
            crash-consistent copy. Quiesce the guest first if you can.
          </>
        ) : undefined
      }
      onSubmit={() => {
        if (!canSubmit || !sel) return;
        onCreate?.({
          volumeId,
          sourceName: sel.name,
          name: name.trim(),
          description: desc.trim(),
          force: inUse,
          incremental,
        });
      }}
      groups={[
        {
          fields: [
            {
              id: "cf-backup-source",
              label: "Source volume",
              required: true,
              control: (
                <>
                  <Combobox
                    id="cf-backup-source"
                    value={volumeId}
                    options={options}
                    placeholder="Search volumes by name…"
                    emptyText="No matching volumes"
                    onChange={(val) => setVolumeId(val)}
                  />
                  {sel ? (
                    <div className={styles.sourceMeta}>
                      <span className={styles.sourceMetaIcon}><BkGlyph d={BK_PATH.hdd} size={14} sw={1.7} /></span>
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
            {
              id: "cf-backup-name",
              label: "Name",
              error: nameError,
              control: (
                <Input
                  id="cf-backup-name"
                  value={name}
                  placeholder={placeholder}
                  aria-invalid={!!nameError || undefined}
                  aria-describedby={nameError ? "cf-backup-name-error" : undefined}
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
            {
              id: "cf-backup-desc",
              label: "Description",
              error: descError,
              control: (
                <Textarea
                  id="cf-backup-desc"
                  rows={2}
                  value={desc}
                  placeholder="Optional — why this backup exists"
                  aria-invalid={!!descError || undefined}
                  aria-describedby={descError ? "cf-backup-desc-error" : undefined}
                  onChange={(e) => setDesc(e.target.value)}
                />
              ),
            },
          ],
        },
        {
          // Incremental (advanced, default off = full). The eligibility gate
          // reads off the SELECTION, so a blocked switch can never be flipped on
          // to "discover" why it is blocked.
          fields: [
            {
              label: (
                <span className={cn(styles.incToggleHead, incBlocked && styles.incToggleBad)}>
                  <span className={incremental ? styles.incToggleHeadIconOn : styles.incToggleHeadIcon}>
                    <BkGlyph d={BK_PATH.incr} size={15} sw={1.8} />
                  </span>
                  Incremental backup
                </span>
              ),
              control: (
                <Switch
                  checked={incremental}
                  disabled={incBlocked}
                  aria-label="Incremental backup"
                  // The switch is disabled when blocked, so it can never be
                  // flipped on to "discover" why — the reason has to sit next
                  // to it instead. Short and muted, not a red field error: this
                  // isn't a rejected submission, it's why the control is off.
                  hint={
                    incBlocked && sel
                      ? !hasBase
                        ? "No prior full backup. Take one first, or leave this off."
                        : `Grew since its last backup, from ${fullSize} GiB to ${sel.size} GiB. Take a new one first.`
                      : "Stores only the delta since the last backup. Requires a prior full backup of this volume."
                  }
                  onChange={setIncremental}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
