"use client";

/**
 * EditFloatingIpDescriptionDialog — the Description field's own inline edit.
 *
 * The pencil sits ON the Description row, so it edits that row and nothing
 * else. Opening the whole "Edit Floating IP" form from there would put the QoS
 * policy in front of an operator who asked to change one line of text, and let
 * them change it by accident — an inline affordance has to scope to the value
 * it is attached to. The action bar's Edit opens the full form.
 *
 * Shaped after the instance's own Edit-description dialog (`ParamDialog`,
 * kind `desc`): ONE single-column group holding the field, and no readonly
 * identity card above it. The card belongs to a form that acts on a resource
 * — it tells you which one you are about to change. This dialog is one row of
 * one screen, opened from that row, under a header already showing the
 * address; repeating the address there would make a one-field edit look like a
 * resource operation.
 *
 * `standard` (520), not `narrow`: the control is a textarea, sized like the
 * instance's dialog (`server-detail-dialogs.tsx`, PARAM_DIALOG_SIZE).
 *
 * Reset-on-open is the shared `useDialogResetKey` remount, so the textarea is
 * re-seeded from the live value every time it opens rather than keeping a
 * previous, abandoned edit.
 */

import * as React from "react";

import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/patterns/FormDialog";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";

const FIELD_ID = "cf-fip-edit-description";

interface EditFloatingIpDescriptionDialogProps {
  open: boolean;
  onClose: () => void;
  description: string;
  onSubmit: (description: string) => void;
}

export function EditFloatingIpDescriptionDialog(
  props: EditFloatingIpDescriptionDialogProps,
) {
  const resetKey = useDialogResetKey(props.open);
  return <EditFloatingIpDescriptionDialogBody key={resetKey} {...props} />;
}

function EditFloatingIpDescriptionDialogBody({
  open,
  onClose,
  description: initial,
  onSubmit,
}: EditFloatingIpDescriptionDialogProps) {
  const [description, setDescription] = React.useState(initial);

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.edit}
      // Titles the dialog after the PROPERTY, not the resource — "Edit
      // description", the same lexicon entry the instance's own dialog uses
      // (PARAM_DIALOG_COPY.desc) — so it is never mistaken for the
      // whole-resource form.
      resourceType="description"
      size="standard"
      groups={[
        {
          columns: 1,
          fields: [
            {
              id: FIELD_ID,
              label: "Description",
              control: (
                <Textarea
                  id={FIELD_ID}
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
      onSubmit={() => onSubmit(description)}
    />
  );
}
