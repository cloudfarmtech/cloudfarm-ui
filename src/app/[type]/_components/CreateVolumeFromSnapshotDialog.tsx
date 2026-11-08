"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { FormDialog, NumberStepper } from "@/components/patterns/FormDialog";
import { SNAP_PATH, SnapGlyph } from "@/components/icons";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";
import { maxLengthError } from "@/lib/validation/field-rules";
import type { SnapshotRow } from "./snapshot-config";

export interface CreateVolumeValues {
  snapshotId: string;
  name: string;
  size: number;
}

interface CreateVolumeFromSnapshotDialogProps {
  open: boolean;
  onClose: () => void;
  snapshot: SnapshotRow | null;
  /** Fired with the create payload, sent to
   *  `POST /volumes { snapshot_id, size, name }`. */
  onCreate?: (values: CreateVolumeValues) => void;
}

const NAME_ID = "cf-snap-vol-name";

// Cross-resource restore — provisions a new, independent volume from a snapshot.
//
// The size floor is STRUCTURAL: the `NumberStepper` clamps to
// `min = snapshot.size`, so a volume can grow from a snapshot but cannot be
// driven below it at all. There is no sub-floor error state or empty-size
// state; `size` is always a valid number.
export function CreateVolumeFromSnapshotDialog(props: CreateVolumeFromSnapshotDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <CreateVolumeFromSnapshotDialogBody key={resetKey} {...props} />;
}

function CreateVolumeFromSnapshotDialogBody({
  open,
  onClose,
  snapshot,
  onCreate,
}: CreateVolumeFromSnapshotDialogProps) {
  const floor = snapshot?.size ?? 1;

  const [name, setName] = React.useState(snapshot ? `${snapshot.name ?? snapshot.id}-restore` : "");
  const [size, setSize] = React.useState<number>(floor);

  if (!snapshot) return null;

  const nameBad = !name.trim();
  const nameLengthError = maxLengthError(name, 255, "Name");
  const tooLong = !!nameLengthError;
  const canSubmit = !nameBad && !tooLong;

  const reason = nameBad ? "Name is required" : tooLong ? "Name is too long" : undefined;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      onSubmit={() => onCreate?.({ snapshotId: snapshot.id, name: name.trim(), size })}
      verb={VERBS.create}
      resourceType="volumes"
      size="standard"
      note="Provisions a new, independent volume from this snapshot. The snapshot is unchanged."
      groups={[
        {
          variant: "readonly",
          fields: [
            { label: "Snapshot", value: snapshot.name ?? snapshot.id },
            { label: "Size", value: floor, type: "size", from: "GiB" },
          ],
        },
        {
          fields: [
            {
              id: NAME_ID,
              label: "New volume name",
              required: true,
              error: nameLengthError,
              control: (
                <Input
                  id={NAME_ID}
                  value={name}
                  placeholder={`${snapshot.name ?? "snapshot"}-restore`}
                  aria-required
                  aria-invalid={tooLong}
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
            {
              // The label carries the unit, so the stepper takes no `unit` — the
              // readonly block above already carries a "Size" row for the
              // SNAPSHOT and two bare "Size" labels would read as the same field.
              id: "cf-snap-vol-size",
              label: "Size (GiB)",
              required: true,
              hint: `At least the snapshot’s ${floor} GiB. Can grow, not shrink.`,
              // The stepper takes a typed value, so a 2000 GiB volume is typed
              // rather than reached in 180 clicks. `id` wires the field's
              // <label htmlFor> to the inner input.
              control: (
                <NumberStepper
                  id="cf-snap-vol-size"
                  value={size}
                  min={floor}
                  step={10}
                  onChange={setSize}
                />
              ),
            },
          ],
        },
      ]}
      submit={{
        icon: <SnapGlyph d={SNAP_PATH.restore} size={16} sw={1.7} />,
        disabled: !canSubmit,
        disabledReason: reason,
      }}
    />
  );
}
