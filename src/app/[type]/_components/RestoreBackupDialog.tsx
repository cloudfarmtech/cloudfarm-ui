"use client";

import * as React from "react";

import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { RadioGroup } from "@/components/ui/radio-group";
import { FormDialog, PickerState } from "@/components/patterns/FormDialog";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";
import { maxLengthError } from "@/lib/validation/field-rules";

import { BK_PATH, BkGlyph, BackupIcon } from "@/components/icons";
import type { BackupRow, VolumeCandidate } from "./backup-config";
import styles from "./backup.module.css";

export interface RestoreBackupValues {
  backupId: string;
  backupName: string;
  backupSize: number;
  mode: "new" | "existing";
  /** New-volume mode — the name of the volume Cinder creates. */
  name?: string;
  /** Existing-volume mode — the id of the volume being overwritten. */
  volumeId?: string;
  /** Existing-volume mode — its name (for the toast). */
  targetName?: string;
}

interface RestoreBackupDialogProps {
  open: boolean;
  onClose: () => void;
  /** The backup being restored (null when closed). */
  backup: BackupRow | null;
  /** Candidate target volumes — filtered here to `available` & size ≥ backup size. */
  volumes: VolumeCandidate[];
  /** Fired with the restore payload, sent as
   *  `POST /backups/{id}/restore { name } | { volume_id }`. */
  onRestore?: (values: RestoreBackupValues) => void;
}

type Mode = "new" | "existing";

// Restore to a NEW volume (name) or an EXISTING volume (overwrite).
// Existing-mode requires an explicit acknowledgement that gates the
// danger submit. Enabled only when the backup is `available` (gated upstream).
/** The two restore modes. Module scope so the list is the same array on every
 *  render rather than a new one the radio group has to treat as changed. */
const radioOptions = [
  { value: "new", label: "New volume", hint: "Create a fresh volume from this backup." },
  { value: "existing", label: "Existing volume", hint: "Overwrite an available volume’s data." },
];

export function RestoreBackupDialog(props: RestoreBackupDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <RestoreBackupDialogBody key={resetKey} {...props} />;
}

function RestoreBackupDialogBody({ open, onClose, backup, volumes, onRestore }: RestoreBackupDialogProps) {
  const [mode, setMode] = React.useState<Mode>("new");
  // Seeded at mount, and the body remounts on every open
  // (`useDialogResetKey`), so the name carries the CURRENT backup.
  const [name, setName] = React.useState(backup ? `${backup.name ?? backup.id}-restore` : "");
  const [targetVol, setTargetVol] = React.useState("");
  const [ack, setAck] = React.useState(false);

  const floor = backup?.size ?? 1;
  const isNew = mode === "new";

  // Existing candidates: available volumes large enough to hold the backup.
  const candidates = volumes.filter((x) => x.status === "available" && x.size >= floor);
  const target = candidates.find((x) => x.id === targetVol) ?? null;

  const nameBad = !name.trim();
  const nameLengthError = maxLengthError(name, 255, "Name");
  const tooLong = !!nameLengthError;
  const canSubmit = isNew ? !nameBad && !tooLong : !!target && ack;

  const options: ComboboxOption[] = candidates.map((x) => ({
    value: x.id,
    label: x.name,
    description: `${x.size} GiB · Available`,
  }));

  const submit = () => {
    if (!canSubmit || !backup) return;
    const base = {
      backupId: backup.id,
      backupName: backup.name ?? backup.id,
      backupSize: floor,
    };
    onRestore?.(
      isNew
        ? { ...base, mode: "new", name: name.trim() }
        : { ...base, mode: "existing", volumeId: target!.id, targetName: target!.name },
    );
  };


  // The one footer line, chosen by mode: what a new-volume restore does, what a
  // target must satisfy, and — once a target is picked — the overwrite warning.
  const note = isNew ? (
    <>
      Cinder creates a fresh{" "}
      <strong className={styles.sizeHelperStrong}>{floor} GiB</strong> volume from this backup.
      Nothing existing is touched.
    </>
  ) : target ? (
    <>
      All current data on <strong>{target.name}</strong> is replaced by the backup’s contents.
      This action cannot be undone.
    </>
  ) : (
    <>
      Target must be <strong className={styles.sizeHelperStrong}>available</strong> and at least
      the backup’s <strong className={styles.sizeHelperStrong}>{floor} GiB</strong>.
    </>
  );

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.restore}
      resourceType="backups"
      size="standard"
      submit={{
        label: isNew ? "Restore to new volume" : "Overwrite & restore",
        tone: isNew ? "primary" : "destructive",
        icon: <BkGlyph d={BK_PATH.restore} size={16} sw={1.7} />,
        disabled: !canSubmit,
      }}
      note={backup ? note : undefined}
      noteTone={!isNew && target ? "warning" : "info"}
      onSubmit={submit}
      groups={[
        {
          // The backup being restored is the group's own identity
          // (icon + name), not one more field row.
          variant: "readonly",
          hidden: !backup,
          icon: <BackupIcon size={16} strokeWidth={1.6} />,
          subject: backup?.name ?? backup?.id,
          fields: [
            { label: "Size", value: `${floor} GiB` },
            { label: "Type", value: backup?.incremental ? "Incremental" : "Full" },
          ],
        },
        {
          hidden: !backup,
          fields: [
            {
              label: "Restore target",
              control: (
                <RadioGroup
                  aria-label="Restore target"
                  value={mode}
                  options={radioOptions}
                  onChange={(val) => { setMode(val as Mode); setAck(false); }}
                />
              ),
            },
          ],
        },
        {
          hidden: !backup || !isNew,
          fields: [
            {
              id: "cf-restore-name",
              label: "New volume name",
              required: true,
              error: nameLengthError,
              control: (
                <Input
                  id="cf-restore-name"
                  value={name}
                  placeholder={`${backup?.name ?? "backup"}-restore`}
                  aria-required
                  aria-invalid={tooLong || undefined}
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
          ],
        },
        {
          hidden: !backup || isNew,
          fields: [
            {
              id: "cf-restore-target",
              label: "Target volume",
              required: true,
              control: candidates.length ? (
                <Combobox
                  id="cf-restore-target"
                  value={targetVol}
                  options={options}
                  placeholder="Search volumes…"
                  emptyText="No eligible volumes"
                  onChange={(val) => { setTargetVol(val); setAck(false); }}
                />
              ) : (
                <PickerState
                  state="empty"
                  message={`No available volume is at least ${floor} GiB. Detach or create a large-enough volume first.`}
                />
              ),
            },
            ...(target
              ? [
                  // An acknowledgement is a sentence you agree with, so
                  // the sentence sits beside the box on one row rather than
                  // above it as a label with a naked checkbox underneath.
                  {
                    check: {
                      label: (
                        <>
                          I understand this permanently overwrites <strong>{target.name}</strong>.
                        </>
                      ),
                      checked: ack,
                      onChange: setAck,
                    },
                  },
                ]
              : []),
          ],
        },
      ]}
    />
  );
}
