"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/patterns/FormDialog";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";
import { maxLengthError } from "@/lib/validation/field-rules";

import type { SnapshotRow } from "./snapshot-config";

export interface EditSnapshotValues {
  id: string;
  name: string;
  description: string;
}

interface EditSnapshotDialogProps {
  open: boolean;
  onClose: () => void;
  snapshot: SnapshotRow | null;
  onSave?: (values: EditSnapshotValues) => void;
}

export function EditSnapshotDialog(props: EditSnapshotDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <EditSnapshotDialogBody key={resetKey} {...props} />;
}

function EditSnapshotDialogBody({ open, onClose, snapshot, onSave }: EditSnapshotDialogProps) {
  // Seeded at mount, and the body remounts on every open (`useDialogResetKey`),
  // so the fields carry the CURRENT snapshot from the first frame.
  const [name, setName] = React.useState(snapshot?.name ?? "");
  const [desc, setDesc] = React.useState(snapshot?.desc ?? "");

  const nameBad = !name.trim();
  const nameLengthError = maxLengthError(name, 255, "Name");
  const tooLong = !!nameLengthError;
  const canSubmit = !nameBad && !tooLong;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="volume-snapshots"
      size="standard"
      submit={{ disabled: !canSubmit }}
      onSubmit={() => { if (snapshot) onSave?.({ id: snapshot.id, name: name.trim(), description: desc.trim() }); }}
      groups={[
        {
          fields: [
            {
              id: "cf-snap-edit-name",
              label: "Name",
              required: true,
              error: nameLengthError,
              control: (
                <Input
                  id="cf-snap-edit-name"
                  value={name}
                  aria-required
                  aria-invalid={tooLong || undefined}
                  autoFocus
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
            {
              id: "cf-snap-edit-desc",
              label: "Description",
              control: (
                <Textarea
                  id="cf-snap-edit-desc"
                  rows={3}
                  value={desc}
                  placeholder="Optional notes about this snapshot"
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
