"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { astralCharError, maxLengthError, requiredError } from "@/lib/validation/field-rules";

/** Neutron's own column bound — the same one Create security group composes. */
const FIELD_MAX = 255;

export interface EditSecurityGroupTarget {
  /** Full Neutron id — needed for the PUT. */
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
}

interface EditSecurityGroupDialogProps {
  target: EditSecurityGroupTarget | null;
  open: boolean;
  onClose: () => void;
  /**
   * Submit handler — the saved name/description are handed to the caller's
   * tracked mutation (PUT /v2.0/security-groups/{id}). The caller closes the
   * dialog and owns the toast lifecycle.
   */
  onSubmit?: (values: { name: string; description: string }) => void;
}

/**
 * Edit security group — FormDialog · `standard` (520), launched from the list row kebab and
 * the detail action bar. Name (required) + Description ONLY — `stateful` is not
 * editable post-attach and `shared` is admin RBAC, so neither is surfaced. The
 * `default` group locks the Name field (Neutron 409s any update carrying `name`
 * on that group) and shows a note explaining why; the description
 * stays editable. Save drives the PUT /v2.0/security-groups/{id}.
 */
export function EditSecurityGroupDialog(props: EditSecurityGroupDialogProps) {
  // Keyed on the target too, not just the open edge: a row's own "Edit" can
  // retarget this dialog to a different group without `open` going false.
  const resetKey = useDialogResetKey(props.open, props.target?.id);
  return <EditSecurityGroupDialogBody key={resetKey} {...props} />;
}

function EditSecurityGroupDialogBody({ target, open, onClose, onSubmit }: EditSecurityGroupDialogProps) {
  const [name, setName] = React.useState(target?.name ?? "");
  const [description, setDescription] = React.useState(target?.description ?? "");
  const [touched, setTouched] = React.useState(false);
  const fid = React.useId();

  // Neutron refuses any update to the default group that carries `name` — the
  // field is shown, disabled and explained, rather than offering a rename that
  // always 409s.
  const nameLocked = !!target?.isDefault;

  // The SAME rules Create security group composes, from the same shared
  // module, so one field of one resource is never validated two ways (Create
  // refusing an emoji before sending while Edit posts it and takes Neutron's
  // 500). `astralCharError`, never a charset allow-list: `тест-ру` and `日本語`
  // create fine (202); only 4-byte characters hit the utf8mb3 column.
  const nameEmpty = requiredError(name, "Name");
  const nameRule = maxLengthError(name, FIELD_MAX, "Name") ?? astralCharError(name, "Name");
  const nameError = (touched ? nameEmpty : undefined) ?? nameRule;
  const descError =
    maxLengthError(description, FIELD_MAX, "Description") ??
    astralCharError(description, "Description");
  const blocked = nameLocked ? descError : (nameEmpty ?? nameRule ?? descError);

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="security-groups"
      size="standard"
      groups={[
        {
          fields: [
            {
              id: `${fid}-name`,
              label: "Name",
              required: true,
              error: nameLocked ? undefined : nameError,
              hint: nameLocked ? "The default group’s name is fixed" : undefined,
              control: (
                <Input
                  id={`${fid}-name`}
                  value={name}
                  autoFocus={!nameLocked}
                  disabled={nameLocked}
                  aria-invalid={!nameLocked && !!nameError ? true : undefined}
                  aria-describedby={!nameLocked && nameError ? `${fid}-name-error` : undefined}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => setTouched(true)}
                />
              ),
            },
            {
              id: `${fid}-desc`,
              label: "Description",
              error: descError,
              control: (
                <Textarea
                  id={`${fid}-desc`}
                  rows={3}
                  aria-invalid={!!descError || undefined}
                  aria-describedby={descError ? `${fid}-desc-error` : undefined}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
      note={
        target?.isDefault
          ? "This is the default group. Its name can’t be changed and it can’t be deleted — you can still edit the description."
          : undefined
      }
      submit={{ disabled: !!blocked, disabledReason: blocked }}
      onSubmit={() => onSubmit?.({ name: name.trim(), description })}
    />
  );
}
