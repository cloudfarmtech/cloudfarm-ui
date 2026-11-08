"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { astralCharError, maxLengthError, requiredError } from "@/lib/validation/field-rules";

const NAME_ID = "cf-secgroup-name";
const DESC_ID = "cf-secgroup-desc";
/** Neutron's `security_groups.name` / `.description` columns are both String(255). */
const FIELD_MAX = 255;

interface CreateSecurityGroupDialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * Submit handler — the name/description are handed to the caller's tracked
   * launcher (POST /v2.0/security-groups), which owns the toast lifecycle and
   * the "Review rules" deep-link to the new group.
   */
  onSubmit?: (values: { name: string; description: string }) => void;
}

export function CreateSecurityGroupDialog(props: CreateSecurityGroupDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <CreateSecurityGroupDialogBody key={resetKey} {...props} />;
}

function CreateSecurityGroupDialogBody({ open, onClose, onSubmit }: CreateSecurityGroupDialogProps) {
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [touched, setTouched] = React.useState(false);
  // Only a field the user ENGAGED (pressed or typed in) counts as touched on
  // blur — DialogShell auto-focuses the first body control, so the blur from the
  // user's first click elsewhere is not a user signal. See CreateRouterDialog
  // for the full rationale.
  const [engaged, setEngaged] = React.useState(false);

  // Composed from the shared rules (`src/lib/validation/field-rules.ts`), the
  // same bound Neutron's own columns carry. Emptiness is `requiredError`'s
  // message and nothing else's, so the `??` chain shows one message at a time.
  //
  // `astralCharError`, NOT the key-pair allow-list: names such as `тест-ру` and
  // `日本語` create fine (202) and only 4-byte characters hit the utf8mb3 column
  // and come back 500. A charset allow-list here would refuse names Neutron
  // accepts.
  const nameRule =
    maxLengthError(name, FIELD_MAX, "Name") ?? astralCharError(name, "Name");
  const nameEmpty = requiredError(name, "Name");
  const nameError = (touched ? nameEmpty : undefined) ?? nameRule;
  const descError =
    maxLengthError(description, FIELD_MAX, "Description") ??
    astralCharError(description, "Description");
  const blocked = nameEmpty ?? nameRule ?? descError;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.create}
      resourceType="security-groups"
      size="standard"
      groups={[
        {
          fields: [
            {
              id: NAME_ID,
              label: "Name",
              required: true,
              error: nameError,
              control: (
                <Input
                  id={NAME_ID}
                  value={name}
                  placeholder="e.g. web-tier"
                  autoFocus
                  aria-required
                  aria-invalid={!!nameError || undefined}
                  aria-describedby={nameError ? `${NAME_ID}-error` : undefined}
                  onPointerDown={() => setEngaged(true)}
                  onChange={(e) => { setEngaged(true); setName(e.target.value); }}
                  onBlur={() => { if (engaged) setTouched(true); }}
                />
              ),
            },
            {
              id: DESC_ID,
              label: "Description",
              error: descError,
              control: (
                <Textarea
                  id={DESC_ID}
                  rows={3}
                  value={description}
                  placeholder="What this group protects (optional)"
                  aria-invalid={!!descError || undefined}
                  aria-describedby={descError ? `${DESC_ID}-error` : undefined}
                  onChange={(e) => setDescription(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
      note="A new group starts with default rules that allow all outbound traffic and traffic between its own members. You can review and change them after it’s created."
      submit={{ disabled: !!blocked, disabledReason: blocked }}
      onSubmit={() => {
        if (blocked) { setTouched(true); return; }
        onSubmit?.({ name: name.trim(), description });
      }}
    />
  );
}
