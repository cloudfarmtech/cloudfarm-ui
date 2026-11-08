"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/patterns/FormDialog";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";
import { maxLengthError } from "@/lib/validation/field-rules";

import type { BackupRow } from "./backup-config";

export interface EditBackupValues {
  id: string;
  name: string;
  description: string;
}

interface EditBackupDialogProps {
  open: boolean;
  onClose: () => void;
  backup: BackupRow | null;
  /** Fired with the edited fields, sent to `PUT /backups/{id}`. */
  onSave?: (values: EditBackupValues) => void;
}

// Name + description only (the two mutable fields). Metadata is read-only in
// View; there is no editor for it.
export function EditBackupDialog(props: EditBackupDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <EditBackupDialogBody key={resetKey} {...props} />;
}

function EditBackupDialogBody({ open, onClose, backup, onSave }: EditBackupDialogProps) {
  // Seeded at mount, and the body remounts on every open (`useDialogResetKey`),
  // so the fields carry the CURRENT backup from the first frame.
  const [name, setName] = React.useState(backup?.name ?? "");
  const [desc, setDesc] = React.useState(backup?.desc ?? "");

  const nameBad = !name.trim();
  const nameLengthError = maxLengthError(name, 255, "Name");
  const tooLong = !!nameLengthError;
  const canSubmit = !nameBad && !tooLong;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="backups"
      size="standard"
      submit={{ disabled: !canSubmit }}
      onSubmit={() => { if (backup) onSave?.({ id: backup.id, name: name.trim(), description: desc.trim() }); }}
      groups={[
        {
          fields: [
            {
              id: "cf-backup-edit-name",
              label: "Name",
              required: true,
              error: nameLengthError,
              control: (
                <Input
                  id="cf-backup-edit-name"
                  value={name}
                  aria-required
                  aria-invalid={tooLong || undefined}
                  autoFocus
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
            {
              id: "cf-backup-edit-desc",
              label: "Description",
              control: (
                <Textarea
                  id="cf-backup-edit-desc"
                  rows={3}
                  value={desc}
                  placeholder="Optional notes about this backup"
                  onChange={(e) => setDesc(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
